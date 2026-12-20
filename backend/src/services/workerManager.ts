import { AppError } from '../errors.js';
import type { WorkerId, WorkerSnapshot, WorkerState } from '../types.js';
import { WORKER_IDS } from '../types.js';
import { sleep } from '../utils/ids.js';
import type { EventService } from './eventService.js';
import type { InventoryService } from './inventoryService.js';
import type { LockService } from './lockService.js';

interface WorkerRuntime {
  id: WorkerId;
  name: string;
  state: WorkerState;
  running: boolean;
  currentTask: string | null;
  currentResource: string | null;
  fencingToken: number | null;
  ownerToken: string | null;
  lastError: string | null;
  lastUpdatedAt: number;
  generation: number;
}

const WORKER_NAMES: Record<WorkerId, string> = {
  'worker-a': 'Worker A',
  'worker-b': 'Worker B',
  'worker-c': 'Worker C',
};

export class WorkerManager {
  private readonly workers = new Map<WorkerId, WorkerRuntime>();

  constructor(
    private readonly locks: LockService,
    private readonly inventory: InventoryService,
    private readonly events: EventService,
  ) {
    for (const id of WORKER_IDS) {
      this.workers.set(id, this.fresh(id));
    }
  }

  list(): WorkerSnapshot[] {
    return WORKER_IDS.map((id) => this.snapshot(this.require(id)));
  }

  get(workerId: WorkerId): WorkerSnapshot {
    return this.snapshot(this.require(workerId));
  }

  async start(workerId: WorkerId): Promise<WorkerSnapshot> {
    const worker = this.require(workerId);
    if (worker.state === 'CRASHED') {
      throw new AppError(409, 'WORKER_CRASHED', `${worker.name} is crashed; restart it first`);
    }
    worker.running = true;
    if (worker.state === 'COMPLETED' || worker.state === 'FAILED') {
      worker.state = 'IDLE';
    }
    worker.lastError = null;
    this.touch(worker);
    await this.events.record('WORKER_STARTED', `${worker.name} started`, { workerId });
    return this.snapshot(worker);
  }

  async stop(workerId: WorkerId): Promise<WorkerSnapshot> {
    const worker = this.require(workerId);
    worker.generation += 1;
    worker.running = false;
    await this.releaseIfHeld(worker);
    worker.state = 'IDLE';
    worker.currentTask = null;
    worker.currentResource = null;
    worker.fencingToken = null;
    this.touch(worker);
    await this.events.record('WORKER_STOPPED', `${worker.name} stopped`, { workerId });
    return this.snapshot(worker);
  }

  async crash(workerId: WorkerId): Promise<WorkerSnapshot> {
    const worker = this.require(workerId);
    worker.generation += 1;
    worker.running = false;
    worker.state = 'CRASHED';
    worker.currentTask = 'crashed';
    worker.lastError = 'Worker crashed without releasing its lock';
    this.touch(worker);
    await this.events.record('WORKER_CRASHED', `${worker.name} crashed; held lock will expire in Redis`, {
      workerId,
      resourceId: worker.currentResource,
      payload: { fencingToken: worker.fencingToken, resourceId: worker.currentResource },
    });
    return this.snapshot(worker);
  }

  async restart(workerId: WorkerId): Promise<WorkerSnapshot> {
    const worker = this.require(workerId);
    worker.generation += 1;
    worker.running = true;
    worker.state = 'IDLE';
    worker.currentTask = null;
    worker.currentResource = null;
    worker.fencingToken = null;
    worker.ownerToken = null;
    worker.lastError = null;
    this.touch(worker);
    await this.events.record('WORKER_RESTARTED', `${worker.name} restarted`, { workerId });
    return this.snapshot(worker);
  }

  async acquire(workerId: WorkerId, resourceId: string, ttlMs?: number): Promise<WorkerSnapshot> {
    const worker = this.requireAvailable(workerId);
    worker.state = 'WAITING';
    worker.currentTask = 'acquire-lock';
    worker.currentResource = resourceId;
    this.touch(worker);

    const result = await this.locks.acquireLock(resourceId, workerId, ttlMs);
    if (result.result !== 'ACQUIRED') {
      worker.state = 'FAILED';
      worker.lastError = `Lock not acquired: ${result.result}`;
      this.touch(worker);
      return this.snapshot(worker);
    }

    worker.state = 'LOCK_ACQUIRED';
    worker.ownerToken = result.ownerToken;
    worker.fencingToken = result.fencingToken;
    worker.currentResource = resourceId;
    worker.lastError = null;
    this.touch(worker);
    return this.snapshot(worker);
  }

  async release(workerId: WorkerId): Promise<WorkerSnapshot> {
    const worker = this.requireAvailable(workerId);
    if (!worker.ownerToken || !worker.currentResource) {
      throw new AppError(409, 'WORKER_HAS_NO_LOCK', `${worker.name} does not hold a lock`);
    }
    const result = await this.locks.releaseLock(worker.currentResource, worker.ownerToken);
    if (result.result === 'RELEASED') {
      worker.ownerToken = null;
      worker.fencingToken = null;
      worker.currentResource = null;
      worker.state = 'IDLE';
      worker.currentTask = null;
      worker.lastError = null;
    } else {
      worker.state = 'FAILED';
      worker.lastError = `Release failed: ${result.result}`;
    }
    this.touch(worker);
    return this.snapshot(worker);
  }

  async renew(workerId: WorkerId, ttlMs?: number): Promise<WorkerSnapshot> {
    const worker = this.requireAvailable(workerId);
    if (!worker.ownerToken || !worker.currentResource) {
      throw new AppError(409, 'WORKER_HAS_NO_LOCK', `${worker.name} does not hold a lock`);
    }
    const result = await this.locks.renewLock(worker.currentResource, worker.ownerToken, ttlMs);
    if (result.result === 'RENEWED') {
      worker.lastError = null;
      worker.state = worker.state === 'EXECUTING' ? 'EXECUTING' : 'LOCK_ACQUIRED';
    } else {
      worker.state = 'FAILED';
      worker.lastError = `Renew failed: ${result.result}`;
      if (result.result === 'EXPIRED') {
        worker.ownerToken = null;
      }
    }
    this.touch(worker);
    return this.snapshot(worker);
  }

  async execute(
    workerId: WorkerId,
    options: {
      resourceId: string;
      ttlMs?: number;
      durationMs?: number;
      writeInventory?: boolean;
      productId?: string;
    },
  ): Promise<WorkerSnapshot> {
    const worker = this.requireAvailable(workerId);
    const generation = worker.generation;
    const durationMs = options.durationMs ?? 1500;

    if (!worker.ownerToken || worker.currentResource !== options.resourceId) {
      const acquired = await this.acquire(workerId, options.resourceId, options.ttlMs);
      if (acquired.state !== 'LOCK_ACQUIRED') {
        return acquired;
      }
    }

    worker.state = 'EXECUTING';
    worker.currentTask = `execute:${durationMs}ms`;
    this.touch(worker);
    await this.events.record('WORKER_TASK_STARTED', `${worker.name} started a ${durationMs}ms task`, {
      workerId,
      resourceId: options.resourceId,
      payload: { durationMs, fencingToken: worker.fencingToken },
    });

    await sleep(durationMs);

    if (worker.generation !== generation || !worker.running) {
      return this.snapshot(worker);
    }

    try {
      if (options.writeInventory && options.productId && worker.fencingToken) {
        await this.inventory.applyFencedStockWrite(
          options.productId,
          worker.fencingToken,
          1,
          `${workerId}-task-${Date.now()}`,
        );
      }

      if (worker.ownerToken && worker.currentResource) {
        const released = await this.locks.releaseLock(worker.currentResource, worker.ownerToken);
        if (released.result !== 'RELEASED') {
          worker.state = 'FAILED';
          worker.lastError = `Task finished but lock release returned ${released.result}`;
          await this.events.record('WORKER_TASK_FAILED', `${worker.name} could not release after task`, {
            workerId,
            resourceId: options.resourceId,
            payload: { result: released.result },
          });
          this.touch(worker);
          return this.snapshot(worker);
        }
      }

      worker.state = 'COMPLETED';
      worker.currentTask = null;
      worker.currentResource = null;
      worker.ownerToken = null;
      worker.fencingToken = null;
      worker.lastError = null;
      this.touch(worker);
      await this.events.record('WORKER_TASK_COMPLETED', `${worker.name} completed its task`, {
        workerId,
        resourceId: options.resourceId,
      });
      return this.snapshot(worker);
    } catch (error) {
      worker.state = 'FAILED';
      worker.lastError = error instanceof Error ? error.message : 'Task failed';
      this.touch(worker);
      await this.events.record('WORKER_TASK_FAILED', `${worker.name} task failed`, {
        workerId,
        resourceId: options.resourceId,
        payload: { error: worker.lastError },
      });
      return this.snapshot(worker);
    }
  }

  getHeldToken(workerId: WorkerId): { resourceId: string; ownerToken: string; fencingToken: number } | null {
    const worker = this.require(workerId);
    if (!worker.ownerToken || !worker.currentResource || worker.fencingToken === null) {
      return null;
    }
    return {
      resourceId: worker.currentResource,
      ownerToken: worker.ownerToken,
      fencingToken: worker.fencingToken,
    };
  }

  private async releaseIfHeld(worker: WorkerRuntime): Promise<void> {
    if (worker.ownerToken && worker.currentResource) {
      await this.locks.releaseLock(worker.currentResource, worker.ownerToken);
    }
    worker.ownerToken = null;
  }

  private require(workerId: WorkerId): WorkerRuntime {
    const worker = this.workers.get(workerId);
    if (!worker) {
      throw new AppError(404, 'WORKER_NOT_FOUND', `Unknown worker ${workerId}`);
    }
    return worker;
  }

  private requireAvailable(workerId: WorkerId): WorkerRuntime {
    const worker = this.require(workerId);
    if (worker.state === 'CRASHED') {
      throw new AppError(409, 'WORKER_CRASHED', `${worker.name} is crashed`);
    }
    if (!worker.running) {
      throw new AppError(409, 'WORKER_STOPPED', `${worker.name} is stopped; start it first`);
    }
    return worker;
  }

  private snapshot(worker: WorkerRuntime): WorkerSnapshot {
    return {
      id: worker.id,
      name: worker.name,
      state: worker.state,
      running: worker.running,
      currentTask: worker.currentTask,
      currentResource: worker.currentResource,
      fencingToken: worker.fencingToken,
      lastError: worker.lastError,
      lastUpdatedAt: worker.lastUpdatedAt,
    };
  }

  private fresh(id: WorkerId): WorkerRuntime {
    return {
      id,
      name: WORKER_NAMES[id],
      state: 'IDLE',
      running: false,
      currentTask: null,
      currentResource: null,
      fencingToken: null,
      ownerToken: null,
      lastError: null,
      lastUpdatedAt: Date.now(),
      generation: 0,
    };
  }

  private touch(worker: WorkerRuntime): void {
    worker.lastUpdatedAt = Date.now();
  }
}
