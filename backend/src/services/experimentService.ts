import { AppError } from '../errors.js';
import { sleep } from '../utils/ids.js';
import type { EventService } from './eventService.js';
import type { InventoryService } from './inventoryService.js';
import type { LockService } from './lockService.js';
import type { WorkerManager } from './workerManager.js';

export interface ExpiryExperimentResult {
  productId: string;
  resourceId: string;
  workerAToken: number;
  workerBToken: number;
  workerBWrite: 'accepted' | 'failed';
  workerAStaleWrite: 'rejected' | 'accepted' | 'failed';
  remainingStock: number;
  steps: string[];
}

export class ExperimentService {
  constructor(
    private readonly locks: LockService,
    private readonly workers: WorkerManager,
    private readonly inventory: InventoryService,
    private readonly events: EventService,
  ) {}

  async runExpiryExperiment(input: {
    productId?: string;
    lockTtlMs: number;
    slowTaskMs: number;
  }): Promise<ExpiryExperimentResult> {
    const products = await this.inventory.listProducts();
    const product = input.productId
      ? await this.inventory.getProduct(input.productId)
      : products[0];
    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'No product available for the expiry experiment');
    }

    await this.inventory.resetStock(product.id, Math.max(product.stock, 5));
    const resourceId = this.inventory.resourceIdForProduct(product.id);
    const steps: string[] = [];

    await this.ensureWorkerReady('worker-a');
    await this.ensureWorkerReady('worker-b');

    const acquiredA = await this.locks.acquireLock(resourceId, 'worker-a', input.lockTtlMs);
    if (acquiredA.result !== 'ACQUIRED') {
      throw new AppError(409, 'EXPERIMENT_LOCK_BUSY', 'Could not acquire the experiment lock for Worker A');
    }
    steps.push(`Worker A acquired ${resourceId} with fencing token ${acquiredA.fencingToken} and TTL ${input.lockTtlMs}ms`);

    const slowTask = sleep(input.slowTaskMs);
    steps.push(`Worker A started a slow task lasting ${input.slowTaskMs}ms`);

    await sleep(input.lockTtlMs + 150);
    const statusAfterExpiry = await this.locks.getLockStatus(resourceId);
    if (statusAfterExpiry) {
      steps.push('Lock was still present after the TTL wait; waiting for Redis expiry');
      await sleep(200);
    } else {
      steps.push('Redis expired Worker A lock; the resource is available again');
    }

    const acquiredB = await this.locks.acquireLock(resourceId, 'worker-b', 5000);
    if (acquiredB.result !== 'ACQUIRED') {
      throw new AppError(409, 'EXPERIMENT_TAKEOVER_FAILED', 'Worker B could not acquire the expired lock');
    }
    steps.push(`Worker B acquired the same resource with higher fencing token ${acquiredB.fencingToken}`);

    if (acquiredB.fencingToken <= acquiredA.fencingToken) {
      throw new AppError(500, 'FENCING_NOT_MONOTONIC', 'Worker B did not receive a higher fencing token');
    }

    let workerBWrite: ExpiryExperimentResult['workerBWrite'] = 'failed';
    try {
      await this.inventory.applyFencedStockWrite(
        product.id,
        acquiredB.fencingToken,
        1,
        `expiry-b-${Date.now()}`,
      );
      workerBWrite = 'accepted';
      steps.push('Worker B updated the protected PostgreSQL resource');
    } catch (error) {
      steps.push(`Worker B write failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }

    await slowTask;

    let workerAStaleWrite: ExpiryExperimentResult['workerAStaleWrite'] = 'failed';
    try {
      await this.inventory.applyFencedStockWrite(
        product.id,
        acquiredA.fencingToken,
        1,
        `expiry-a-stale-${Date.now()}`,
      );
      workerAStaleWrite = 'accepted';
      steps.push('Worker A stale write was incorrectly accepted');
    } catch (error) {
      if (error instanceof AppError && error.code === 'STALE_FENCING_TOKEN') {
        workerAStaleWrite = 'rejected';
        steps.push('PostgreSQL rejected Worker A stale fencing token');
      } else {
        steps.push(`Worker A stale write failed: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    }

    await this.locks.releaseLock(resourceId, acquiredB.ownerToken);
    const remaining = await this.inventory.getProduct(product.id);

    await this.events.record('SYSTEM', 'Lock expiry experiment completed', {
      resourceId,
      payload: {
        workerAToken: acquiredA.fencingToken,
        workerBToken: acquiredB.fencingToken,
        workerAStaleWrite,
        workerBWrite,
      },
    });

    return {
      productId: product.id,
      resourceId,
      workerAToken: acquiredA.fencingToken,
      workerBToken: acquiredB.fencingToken,
      workerBWrite,
      workerAStaleWrite,
      remainingStock: remaining.stock,
      steps,
    };
  }

  private async ensureWorkerReady(workerId: 'worker-a' | 'worker-b'): Promise<void> {
    const snapshot = this.workers.get(workerId);
    if (snapshot.state === 'CRASHED') {
      await this.workers.restart(workerId);
    } else if (!snapshot.running) {
      await this.workers.start(workerId);
    }
  }
}
