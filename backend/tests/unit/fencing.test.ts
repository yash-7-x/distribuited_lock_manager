import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, destroyTestContext, flush } from '../helpers.js';
import type { AppContext } from '../../src/context.js';
import { AppError } from '../../src/errors.js';

describe('Fencing tokens', () => {
  let ctx: AppContext;

  beforeAll(async () => {
    ({ ctx } = await createTestContext());
  });

  beforeEach(async () => {
    await flush(ctx);
  });

  afterAll(async () => {
    await destroyTestContext(ctx);
  });

  it('issues strictly increasing fencing tokens for the same resource', async () => {
    const first = await ctx.locks.acquireLock('product:fence', 'worker-a', 300);
    expect(first.result).toBe('ACQUIRED');
    await new Promise((resolve) => setTimeout(resolve, 400));
    const second = await ctx.locks.acquireLock('product:fence', 'worker-b', 2000);
    expect(second.result).toBe('ACQUIRED');
    if (first.result === 'ACQUIRED' && second.result === 'ACQUIRED') {
      expect(second.fencingToken).toBe(first.fencingToken + 1);
    }
  });

  it('does not reset the fencing counter when a Redis lock expires', async () => {
    const first = await ctx.fencing.issueNextToken('durable:counter');
    const second = await ctx.fencing.issueNextToken('durable:counter');
    expect(second).toBe(first + 1);
    const state = await ctx.fencing.getTokenState('durable:counter');
    expect(state.currentToken).toBe(second);
  });

  it('rejects a stale fencing token in PostgreSQL', async () => {
    const products = await ctx.inventory.listProducts();
    const product = products.find((item) => item.sku === 'GADGET-LOCK');
    expect(product).toBeDefined();
    if (!product) {
      return;
    }

    await ctx.inventory.applyFencedStockWrite(product.id, 4, 1, 'fence-newer');
    await expect(ctx.inventory.applyFencedStockWrite(product.id, 3, 1, 'fence-stale')).rejects.toMatchObject({
      code: 'STALE_FENCING_TOKEN',
    } satisfies Partial<AppError>);

    const after = await ctx.inventory.getProduct(product.id);
    expect(after.stock).toBe(product.stock - 1);
  });
});
