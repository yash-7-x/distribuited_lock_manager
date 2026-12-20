import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, destroyTestContext, flush } from '../helpers.js';
import type { AppContext } from '../../src/context.js';
import { sleep } from '../../src/utils/ids.js';

describe('LockService', () => {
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

  it('acquires a lock and returns a cryptographic ownership token plus fencing token', async () => {
    const result = await ctx.locks.acquireLock('resource:alpha', 'worker-a', 2000);
    expect(result.result).toBe('ACQUIRED');
    if (result.result !== 'ACQUIRED') {
      return;
    }
    expect(result.ownerToken).toMatch(/^[a-f0-9]{64}$/);
    expect(result.ownerToken).not.toBe('worker-a');
    expect(result.fencingToken).toBeGreaterThan(0);
    const status = await ctx.locks.getLockStatus('resource:alpha');
    expect(status?.ownerId).toBe('worker-a');
    expect(status?.remainingTtlMs).toBeGreaterThan(0);
  });

  it('allows only one winner when two acquisitions race', async () => {
    const [first, second] = await Promise.all([
      ctx.locks.acquireLock('resource:race', 'worker-a', 2000),
      ctx.locks.acquireLock('resource:race', 'worker-b', 2000),
    ]);
    const acquired = [first, second].filter((result) => result.result === 'ACQUIRED');
    const rejected = [first, second].filter((result) => result.result === 'ALREADY_LOCKED');
    expect(acquired).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it('expires a lock in Redis and lets another worker acquire it', async () => {
    const first = await ctx.locks.acquireLock('resource:ttl', 'worker-a', 250);
    expect(first.result).toBe('ACQUIRED');
    await sleep(400);
    const status = await ctx.locks.getLockStatus('resource:ttl');
    expect(status).toBeNull();
    const second = await ctx.locks.acquireLock('resource:ttl', 'worker-b', 2000);
    expect(second.result).toBe('ACQUIRED');
    if (first.result === 'ACQUIRED' && second.result === 'ACQUIRED') {
      expect(second.fencingToken).toBeGreaterThan(first.fencingToken);
    }
  });

  it('renews a lock only for the current owner token', async () => {
    const acquired = await ctx.locks.acquireLock('resource:renew', 'worker-a', 400);
    expect(acquired.result).toBe('ACQUIRED');
    if (acquired.result !== 'ACQUIRED') {
      return;
    }
    const renewed = await ctx.locks.renewLock('resource:renew', acquired.ownerToken, 2000);
    expect(renewed.result).toBe('RENEWED');
    expect(renewed.remainingTtlMs).toBeGreaterThan(400);

    const wrong = await ctx.locks.renewLock('resource:renew', 'a'.repeat(64), 2000);
    expect(wrong.result).toBe('NOT_OWNER');
  });

  it('rejects release by a non-owner token', async () => {
    const acquired = await ctx.locks.acquireLock('resource:release', 'worker-a', 2000);
    expect(acquired.result).toBe('ACQUIRED');
    const rejected = await ctx.locks.releaseLock('resource:release', 'b'.repeat(64));
    expect(rejected.result).toBe('NOT_OWNER');
    const status = await ctx.locks.getLockStatus('resource:release');
    expect(status?.ownerId).toBe('worker-a');
    if (acquired.result === 'ACQUIRED') {
      const released = await ctx.locks.releaseLock('resource:release', acquired.ownerToken);
      expect(released.result).toBe('RELEASED');
    }
  });

  it('returns EXPIRED when releasing a lock that Redis already removed', async () => {
    const acquired = await ctx.locks.acquireLock('resource:gone', 'worker-a', 200);
    expect(acquired.result).toBe('ACQUIRED');
    await sleep(350);
    if (acquired.result === 'ACQUIRED') {
      const released = await ctx.locks.releaseLock('resource:gone', acquired.ownerToken);
      expect(released.result).toBe('EXPIRED');
    }
  });
});
