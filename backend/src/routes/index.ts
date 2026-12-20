import { Router } from 'express';
import { AppError } from '../errors.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import {
  acquireLockSchema,
  createProductSchema,
  expiryExperimentSchema,
  leaseAcquireSchema,
  leaseReleaseSchema,
  leaseRenewSchema,
  releaseLockSchema,
  renewLockSchema,
  simulatePurchasesSchema,
  workerActionSchema,
} from '../schemas.js';
import type { AppContext } from '../context.js';
import { normalizeWorkerId } from '../utils/ids.js';
import { WORKER_IDS, type WorkerId } from '../types.js';
import { config } from '../config.js';

function parseWorkerId(raw: string): WorkerId {
  const id = normalizeWorkerId(raw);
  if (!WORKER_IDS.includes(id as WorkerId)) {
    throw new AppError(404, 'WORKER_NOT_FOUND', `Unknown worker ${raw}`);
  }
  return id as WorkerId;
}

export function createRouter(ctx: AppContext): Router {
  const router = Router();

  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      const health = await ctx.metrics.health();
      res.status(health.status === 'ok' ? 200 : 503).json(health);
    }),
  );

  router.get(
    '/workers',
    asyncHandler(async (_req, res) => {
      res.json({ workers: ctx.workers.list() });
    }),
  );

  router.post(
    '/workers/:workerId/start',
    asyncHandler(async (req, res) => {
      const worker = await ctx.workers.start(parseWorkerId(req.params.workerId ?? ''));
      res.json({ worker });
    }),
  );

  router.post(
    '/workers/:workerId/stop',
    asyncHandler(async (req, res) => {
      const worker = await ctx.workers.stop(parseWorkerId(req.params.workerId ?? ''));
      res.json({ worker });
    }),
  );

  router.post(
    '/workers/:workerId/crash',
    asyncHandler(async (req, res) => {
      const worker = await ctx.workers.crash(parseWorkerId(req.params.workerId ?? ''));
      res.json({ worker });
    }),
  );

  router.post(
    '/workers/:workerId/restart',
    asyncHandler(async (req, res) => {
      const worker = await ctx.workers.restart(parseWorkerId(req.params.workerId ?? ''));
      res.json({ worker });
    }),
  );

  router.post(
    '/workers/:workerId/acquire',
    asyncHandler(async (req, res) => {
      const body = workerActionSchema.parse(req.body ?? {});
      if (!body.resourceId) {
        throw new AppError(400, 'RESOURCE_REQUIRED', 'resourceId is required');
      }
      const worker = await ctx.workers.acquire(parseWorkerId(req.params.workerId ?? ''), body.resourceId, body.ttlMs);
      res.json({ worker });
    }),
  );

  router.post(
    '/workers/:workerId/release',
    asyncHandler(async (req, res) => {
      const worker = await ctx.workers.release(parseWorkerId(req.params.workerId ?? ''));
      res.json({ worker });
    }),
  );

  router.post(
    '/workers/:workerId/renew',
    asyncHandler(async (req, res) => {
      const body = workerActionSchema.parse(req.body ?? {});
      const worker = await ctx.workers.renew(parseWorkerId(req.params.workerId ?? ''), body.ttlMs);
      res.json({ worker });
    }),
  );

  router.post(
    '/workers/:workerId/execute',
    asyncHandler(async (req, res) => {
      const body = workerActionSchema.parse(req.body ?? {});
      if (!body.resourceId) {
        throw new AppError(400, 'RESOURCE_REQUIRED', 'resourceId is required');
      }
      const worker = await ctx.workers.execute(parseWorkerId(req.params.workerId ?? ''), {
        resourceId: body.resourceId,
        ttlMs: body.ttlMs,
        durationMs: body.durationMs,
        writeInventory: body.writeInventory,
        productId: body.productId,
      });
      res.json({ worker });
    }),
  );

  router.post(
    '/locks/acquire',
    asyncHandler(async (req, res) => {
      const body = acquireLockSchema.parse(req.body ?? {});
      const result = await ctx.locks.acquireLock(body.resourceId, body.ownerId, body.ttlMs ?? config.lockDefaultTtlMs);
      res.status(result.result === 'ACQUIRED' ? 200 : 409).json(result);
    }),
  );

  router.post(
    '/locks/release',
    asyncHandler(async (req, res) => {
      const body = releaseLockSchema.parse(req.body ?? {});
      const result = await ctx.locks.releaseLock(body.resourceId, body.ownerToken);
      const status = result.result === 'RELEASED' ? 200 : result.result === 'NOT_OWNER' ? 403 : 410;
      res.status(status).json(result);
    }),
  );

  router.post(
    '/locks/renew',
    asyncHandler(async (req, res) => {
      const body = renewLockSchema.parse(req.body ?? {});
      const result = await ctx.locks.renewLock(body.resourceId, body.ownerToken, body.ttlMs ?? config.lockDefaultTtlMs);
      const status = result.result === 'RENEWED' ? 200 : result.result === 'NOT_OWNER' ? 403 : 410;
      res.status(status).json(result);
    }),
  );

  router.get(
    '/locks',
    asyncHandler(async (_req, res) => {
      res.json({ locks: await ctx.locks.getAllLocks() });
    }),
  );

  router.get(
    '/locks/:resourceId',
    asyncHandler(async (req, res) => {
      const resourceId = req.params.resourceId ?? '';
      const lock = await ctx.locks.getLockStatus(resourceId);
      if (!lock) {
        res.status(404).json({ result: 'EXPIRED', resourceId, lock: null });
        return;
      }
      res.json({ lock });
    }),
  );

  router.get(
    '/products',
    asyncHandler(async (_req, res) => {
      res.json({ products: await ctx.inventory.listProducts() });
    }),
  );

  router.post(
    '/products',
    asyncHandler(async (req, res) => {
      const body = createProductSchema.parse(req.body ?? {});
      const product = await ctx.inventory.createProduct(body);
      res.status(201).json({ product });
    }),
  );

  router.post(
    '/purchases/simulate',
    asyncHandler(async (req, res) => {
      const body = simulatePurchasesSchema.parse(req.body ?? {});
      const result = await ctx.inventory.simulatePurchases(body);
      res.json({ result });
    }),
  );

  router.get(
    '/leases',
    asyncHandler(async (_req, res) => {
      res.json({ lease: await ctx.leases.getSnapshot() });
    }),
  );

  router.post(
    '/leases/acquire',
    asyncHandler(async (req, res) => {
      const body = leaseAcquireSchema.parse(req.body ?? {});
      const result = await ctx.leases.acquire(body.nodeId, body.ttlMs ?? config.leaseDefaultTtlMs);
      res.status(result.result === 'ACQUIRED' ? 200 : 409).json(result);
    }),
  );

  router.post(
    '/leases/renew',
    asyncHandler(async (req, res) => {
      const body = leaseRenewSchema.parse(req.body ?? {});
      const result = await ctx.leases.renew(body.nodeId, body.leaseToken, body.ttlMs ?? config.leaseDefaultTtlMs);
      const status = result.result === 'RENEWED' ? 200 : result.result === 'NOT_OWNER' ? 403 : 410;
      res.status(status).json(result);
    }),
  );

  router.post(
    '/leases/release',
    asyncHandler(async (req, res) => {
      const body = leaseReleaseSchema.parse(req.body ?? {});
      const result = await ctx.leases.release(body.nodeId, body.leaseToken);
      const status = result.result === 'RELEASED' ? 200 : result.result === 'NOT_OWNER' ? 403 : 410;
      res.status(status).json(result);
    }),
  );

  router.post(
    '/leases/unavailable',
    asyncHandler(async (req, res) => {
      const body = leaseAcquireSchema.pick({ nodeId: true }).parse(req.body ?? {});
      res.json({ lease: await ctx.leases.markUnavailable(body.nodeId) });
    }),
  );

  router.post(
    '/leases/available',
    asyncHandler(async (req, res) => {
      const body = leaseAcquireSchema.pick({ nodeId: true }).parse(req.body ?? {});
      res.json({ lease: await ctx.leases.markAvailable(body.nodeId) });
    }),
  );

  router.post(
    '/leases/simulate/start',
    asyncHandler(async (_req, res) => {
      ctx.leases.startSimulator();
      res.json({ started: true, lease: await ctx.leases.getSnapshot() });
    }),
  );

  router.post(
    '/leases/simulate/stop',
    asyncHandler(async (_req, res) => {
      ctx.leases.stopSimulator();
      res.json({ started: false, lease: await ctx.leases.getSnapshot() });
    }),
  );

  router.post(
    '/experiments/expiry',
    asyncHandler(async (req, res) => {
      const body = expiryExperimentSchema.parse(req.body ?? {});
      const result = await ctx.experiments.runExpiryExperiment(body);
      res.json({ result });
    }),
  );

  router.get(
    '/events',
    asyncHandler(async (req, res) => {
      const limit = Number.parseInt(String(req.query.limit ?? '100'), 10);
      res.json({ events: await ctx.events.list(Number.isFinite(limit) ? limit : 100) });
    }),
  );

  router.get(
    '/metrics',
    asyncHandler(async (_req, res) => {
      res.json({ metrics: await ctx.metrics.snapshot() });
    }),
  );

  router.get(
    '/fencing/:resourceId',
    asyncHandler(async (req, res) => {
      const resourceId = req.params.resourceId ?? '';
      const state = await ctx.fencing.getTokenState(resourceId);
      const events = (await ctx.events.list(100)).filter(
        (event) =>
          event.resourceId === resourceId &&
          (event.type === 'FENCING_TOKEN_ISSUED' || event.type === 'STALE_OPERATION_REJECTED'),
      );
      res.json({ resourceId, ...state, events });
    }),
  );

  return router;
}
