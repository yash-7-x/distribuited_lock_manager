import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createTestContext, destroyTestContext, flush } from '../helpers.js';
import type { AppContext } from '../../src/context.js';
import { sleep } from '../../src/utils/ids.js';

describe('HTTP API', () => {
  let ctx: AppContext;
  let app: Express;

  beforeAll(async () => {
    ({ ctx, app } = await createTestContext());
  });

  beforeEach(async () => {
    await flush(ctx);
    await ctx.workers.restart('worker-a');
    await ctx.workers.restart('worker-b');
    await ctx.workers.restart('worker-c');
    await ctx.workers.stop('worker-a');
    await ctx.workers.stop('worker-b');
    await ctx.workers.stop('worker-c');
  });

  afterAll(async () => {
    ctx.leases.stopSimulator();
    await destroyTestContext(ctx);
  });

  it('reports health from live Redis and PostgreSQL checks', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body.redis.connected).toBe(true);
    expect(response.body.postgres.connected).toBe(true);
  });

  it('starts, crashes, and restarts a worker through the API', async () => {
    const started = await request(app).post('/api/workers/worker-a/start');
    expect(started.status).toBe(200);
    expect(started.body.worker.running).toBe(true);

    const acquired = await request(app)
      .post('/api/workers/worker-a/acquire')
      .send({ resourceId: 'job:crash', ttlMs: 2500 });
    expect(acquired.body.worker.state).toBe('LOCK_ACQUIRED');

    const crashed = await request(app).post('/api/workers/worker-a/crash');
    expect(crashed.body.worker.state).toBe('CRASHED');

    const stillLocked = await request(app).get('/api/locks/job:crash');
    expect(stillLocked.status).toBe(200);
    expect(stillLocked.body.lock.ownerId).toBe('worker-a');

    const restarted = await request(app).post('/api/workers/worker-a/restart');
    expect(restarted.body.worker.state).toBe('IDLE');
    expect(restarted.body.worker.running).toBe(true);
  });

  it('prevents overselling in the protected purchase scenario', async () => {
    const products = await request(app).get('/api/products');
    const product = products.body.products.find((item: { sku: string }) => item.sku === 'WIDGET-BLUE');
    expect(product).toBeDefined();

    const response = await request(app).post('/api/purchases/simulate').send({
      productId: product.id,
      mode: 'protected',
      concurrency: 12,
      quantity: 1,
      resetStock: 5,
    });

    expect(response.status).toBe(200);
    expect(response.body.result.successfulPurchases).toBe(5);
    expect(response.body.result.remainingStock).toBe(0);
    expect(response.body.result.duplicateOrOversoldAttempts).toBe(0);
  });

  it('runs concurrent inventory requests and records comparative metrics', async () => {
    const products = await request(app).get('/api/products');
    const product = products.body.products.find((item: { sku: string }) => item.sku === 'WIDGET-RED');
    const unsafe = await request(app).post('/api/purchases/simulate').send({
      productId: product.id,
      mode: 'unsafe',
      concurrency: 10,
      quantity: 1,
      delayMs: 40,
      resetStock: 6,
    });
    expect(unsafe.status).toBe(200);
    expect(unsafe.body.result.totalRequests).toBe(10);
    expect(unsafe.body.result.executionTimeMs).toBeGreaterThan(0);

    const protectedRun = await request(app).post('/api/purchases/simulate').send({
      productId: product.id,
      mode: 'protected',
      concurrency: 10,
      quantity: 1,
      resetStock: 6,
    });
    expect(protectedRun.body.result.successfulPurchases).toBe(6);
    expect(protectedRun.body.result.remainingStock).toBe(0);
  });

  it('acquires a leader lease and lets another node take over after expiry', async () => {
    const acquired = await request(app).post('/api/leases/acquire').send({ nodeId: 'node-alpha', ttlMs: 300 });
    expect(acquired.status).toBe(200);
    expect(acquired.body.result).toBe('ACQUIRED');

    const blocked = await request(app).post('/api/leases/acquire').send({ nodeId: 'node-beta', ttlMs: 1000 });
    expect(blocked.status).toBe(409);

    await sleep(450);
    const takeover = await request(app).post('/api/leases/acquire').send({ nodeId: 'node-beta', ttlMs: 1500 });
    expect(takeover.status).toBe(200);
    expect(takeover.body.leaderId).toBe('node-beta');
  });

  it('enforces stale fencing rejection in the lock expiry experiment', async () => {
    const products = await request(app).get('/api/products');
    const product = products.body.products[0];
    const response = await request(app).post('/api/experiments/expiry').send({
      productId: product.id,
      lockTtlMs: 400,
      slowTaskMs: 900,
    });
    expect(response.status).toBe(200);
    expect(response.body.result.workerBToken).toBeGreaterThan(response.body.result.workerAToken);
    expect(response.body.result.workerBWrite).toBe('accepted');
    expect(response.body.result.workerAStaleWrite).toBe('rejected');
  });
});
