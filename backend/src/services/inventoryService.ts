import type { DbPool } from '../db/pool.js';
import { AppError } from '../errors.js';
import type { Product, PurchaseSimulationResult } from '../types.js';
import { sleep } from '../utils/ids.js';
import type { EventService } from './eventService.js';
import type { FencingService } from './fencingService.js';
import type { LockService } from './lockService.js';

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

export class InventoryService {
  constructor(
    private readonly pool: DbPool,
    private readonly locks: LockService,
    private readonly fencing: FencingService,
    private readonly events: EventService,
  ) {}

  async listProducts(): Promise<Product[]> {
    const result = await this.pool.query<ProductRow>(
      'SELECT id, sku, name, stock, created_at, updated_at FROM products ORDER BY sku',
    );
    return result.rows.map(mapProduct);
  }

  async getProduct(productId: string): Promise<Product> {
    const result = await this.pool.query<ProductRow>(
      'SELECT id, sku, name, stock, created_at, updated_at FROM products WHERE id = $1',
      [productId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    }
    return mapProduct(row);
  }

  async createProduct(input: { sku: string; name: string; stock: number }): Promise<Product> {
    try {
      const result = await this.pool.query<ProductRow>(
        `
        INSERT INTO products (sku, name, stock)
        VALUES ($1, $2, $3)
        RETURNING id, sku, name, stock, created_at, updated_at
        `,
        [input.sku, input.name, input.stock],
      );
      const row = result.rows[0];
      if (!row) {
        throw new AppError(500, 'PRODUCT_CREATE_FAILED', 'Product insert returned no row');
      }
      return mapProduct(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(409, 'PRODUCT_EXISTS', `Product SKU ${input.sku} already exists`);
      }
      throw error;
    }
  }

  async resetStock(productId: string, stock: number): Promise<Product> {
    const result = await this.pool.query<ProductRow>(
      `
      UPDATE products
      SET stock = $2, updated_at = NOW()
      WHERE id = $1
      RETURNING id, sku, name, stock, created_at, updated_at
      `,
      [productId, stock],
    );
    const row = result.rows[0];
    if (!row) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    }
    return mapProduct(row);
  }

  resourceIdForProduct(productId: string): string {
    return `product:${productId}`;
  }

  async applyFencedStockWrite(productId: string, fencingToken: number, quantity: number, requestId: string): Promise<Product> {
    const resourceId = this.resourceIdForProduct(productId);
    try {
      const product = await this.fencing.withValidatedToken(resourceId, fencingToken, async (client) => {
        const updated = await client.query<ProductRow>(
          `
          UPDATE products
          SET stock = stock - $2, updated_at = NOW()
          WHERE id = $1 AND stock >= $2
          RETURNING id, sku, name, stock, created_at, updated_at
          `,
          [productId, quantity],
        );
        const row = updated.rows[0];
        if (!row) {
          throw new AppError(409, 'INSUFFICIENT_STOCK', 'Insufficient stock for protected update');
        }
        await client.query(
          `
          INSERT INTO purchases (product_id, quantity, request_id, fencing_token, mode, status)
          VALUES ($1, $2, $3, $4, 'protected', 'SUCCESS')
          `,
          [productId, quantity, requestId, fencingToken],
        );
        return mapProduct(row);
      });
      await this.events.record('INVENTORY_UPDATED', `Protected inventory update accepted for ${product.sku}`, {
        resourceId,
        payload: { productId, fencingToken, quantity, remainingStock: product.stock },
      });
      return product;
    } catch (error) {
      if (error instanceof AppError && error.code === 'STALE_FENCING_TOKEN') {
        await this.pool.query(
          `
          INSERT INTO purchases (product_id, quantity, request_id, fencing_token, mode, status)
          VALUES ($1, $2, $3, $4, 'protected', 'REJECTED_FENCING')
          ON CONFLICT (request_id, mode) DO NOTHING
          `,
          [productId, quantity, requestId, fencingToken],
        );
        await this.events.record('STALE_OPERATION_REJECTED', `Stale fencing token ${fencingToken} rejected for ${resourceId}`, {
          resourceId,
          payload: { productId, fencingToken, requestId },
        });
        await this.pool.query(`SELECT 1`); // keep pool warm; rejection already recorded
      }
      throw error;
    }
  }

  async simulatePurchases(input: {
    productId: string;
    mode: 'unsafe' | 'protected';
    concurrency: number;
    quantity: number;
    delayMs?: number;
    resetStock?: number;
  }): Promise<PurchaseSimulationResult> {
    if (typeof input.resetStock === 'number') {
      await this.resetStock(input.productId, input.resetStock);
    }

    const product = await this.getProduct(input.productId);
    const initialStock = product.stock;
    const started = Date.now();
    const delayMs = input.delayMs ?? (input.mode === 'unsafe' ? 30 : 0);

    const tasks = Array.from({ length: input.concurrency }, (_, index) => {
      const requestId = `${input.mode}-${Date.now()}-${index}-${Math.random().toString(16).slice(2)}`;
      if (input.mode === 'unsafe') {
        return this.unsafePurchase(product.id, input.quantity, requestId, delayMs);
      }
      return this.protectedPurchase(product.id, input.quantity, requestId);
    });

    const outcomes = await Promise.all(tasks);
    const remaining = await this.getProduct(product.id);
    const successfulPurchases = outcomes.filter((outcome) => outcome === 'SUCCESS').length;
    const failedPurchases = outcomes.length - successfulPurchases;
    const sold = initialStock - remaining.stock;
    const duplicateOrOversoldAttempts = Math.max(0, successfulPurchases * input.quantity - Math.max(sold, 0));

    const notes =
      input.mode === 'unsafe'
        ? [
            'Unsafe mode uses a read-then-write sequence with no lock and no transactional compare.',
            'Lost updates can report more successful purchases than the stock that actually disappeared.',
            'PostgreSQL still enforces stock >= 0, but that check alone does not prevent lost updates.',
          ]
        : [
            'Protected mode acquires a Redis lock, issues a fencing token, and updates stock in a PostgreSQL transaction.',
            'The database still enforces stock constraints; the lock is coordination, not a replacement for transactions.',
            'A stale fencing token is rejected even if a delayed worker still believes it owns the lock.',
          ];

    return {
      mode: input.mode,
      productId: product.id,
      sku: product.sku,
      initialStock,
      remainingStock: remaining.stock,
      totalRequests: input.concurrency,
      successfulPurchases,
      failedPurchases,
      duplicateOrOversoldAttempts,
      executionTimeMs: Date.now() - started,
      notes,
    };
  }

  private async unsafePurchase(
    productId: string,
    quantity: number,
    requestId: string,
    delayMs: number,
  ): Promise<'SUCCESS' | 'FAILED'> {
    const current = await this.pool.query<{ stock: number }>('SELECT stock FROM products WHERE id = $1', [productId]);
    const stock = current.rows[0]?.stock;
    if (stock === undefined) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    }

    await sleep(delayMs);

    if (stock < quantity) {
      await this.recordPurchase(productId, quantity, requestId, null, 'unsafe', 'REJECTED_STOCK');
      await this.events.record('PURCHASE_FAILED', 'Unsafe purchase failed: insufficient observed stock', {
        payload: { productId, requestId, stock, quantity },
      });
      return 'FAILED';
    }

    try {
      await this.pool.query(
        `
        UPDATE products
        SET stock = $2, updated_at = NOW()
        WHERE id = $1
        `,
        [productId, stock - quantity],
      );
      await this.recordPurchase(productId, quantity, requestId, null, 'unsafe', 'SUCCESS');
      await this.events.record('PURCHASE_SUCCEEDED', 'Unsafe purchase wrote a stale stock value', {
        payload: { productId, requestId, observedStock: stock, writtenStock: stock - quantity },
      });
      return 'SUCCESS';
    } catch (error) {
      await this.recordPurchase(productId, quantity, requestId, null, 'unsafe', 'FAILED');
      await this.events.record('PURCHASE_FAILED', 'Unsafe purchase rejected by database constraint', {
        payload: { productId, requestId, error: error instanceof Error ? error.message : 'unknown' },
      });
      return 'FAILED';
    }
  }

  private async protectedPurchase(
    productId: string,
    quantity: number,
    requestId: string,
  ): Promise<'SUCCESS' | 'FAILED'> {
    const resourceId = this.resourceIdForProduct(productId);
    const ownerId = `purchase:${requestId}`;
    const acquired = await this.acquireWithRetry(resourceId, ownerId, 5000, 8000);
    if (acquired.result !== 'ACQUIRED') {
      await this.recordPurchase(productId, quantity, requestId, null, 'protected', 'FAILED');
      await this.events.record('PURCHASE_FAILED', 'Protected purchase could not acquire the product lock', {
        resourceId,
        payload: { productId, requestId },
      });
      return 'FAILED';
    }

    try {
      await this.applyFencedStockWrite(productId, acquired.fencingToken, quantity, requestId);
      await this.events.record('PURCHASE_SUCCEEDED', 'Protected purchase committed', {
        resourceId,
        payload: { productId, requestId, fencingToken: acquired.fencingToken },
      });
      return 'SUCCESS';
    } catch (error) {
      const status = error instanceof AppError && error.code === 'STALE_FENCING_TOKEN' ? 'REJECTED_FENCING' : 'REJECTED_STOCK';
      if (!(error instanceof AppError && error.code === 'STALE_FENCING_TOKEN')) {
        await this.recordPurchase(productId, quantity, requestId, acquired.fencingToken, 'protected', status);
      }
      await this.events.record('PURCHASE_FAILED', 'Protected purchase failed', {
        resourceId,
        payload: {
          productId,
          requestId,
          reason: error instanceof Error ? error.message : 'unknown',
        },
      });
      return 'FAILED';
    } finally {
      await this.locks.releaseLock(resourceId, acquired.ownerToken);
    }
  }

  private async acquireWithRetry(
    resourceId: string,
    ownerId: string,
    ttlMs: number,
    timeoutMs: number,
  ) {
    const deadline = Date.now() + timeoutMs;
    let last = await this.locks.acquireLock(resourceId, ownerId, ttlMs, { recordRejection: false });
    while (last.result !== 'ACQUIRED' && Date.now() < deadline) {
      await sleep(25);
      last = await this.locks.acquireLock(resourceId, ownerId, ttlMs, { recordRejection: false });
    }
    return last;
  }

  private async recordPurchase(
    productId: string,
    quantity: number,
    requestId: string,
    fencingToken: number | null,
    mode: 'unsafe' | 'protected',
    status: 'SUCCESS' | 'FAILED' | 'REJECTED_FENCING' | 'REJECTED_STOCK',
  ): Promise<void> {
    await this.pool.query(
      `
      INSERT INTO purchases (product_id, quantity, request_id, fencing_token, mode, status)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (request_id, mode) DO NOTHING
      `,
      [productId, quantity, requestId, fencingToken, mode, status],
    );
  }
}

function mapProduct(row: ProductRow): Product {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    stock: row.stock,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code: string }).code === '23505';
}
