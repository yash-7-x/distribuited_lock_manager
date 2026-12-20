import type { Redis } from 'ioredis';
import { config } from '../config.js';
import { AppError } from '../errors.js';
import type { LeaseNodeId, LeaseSnapshot, OperationEvent } from '../types.js';
import { LEASE_NODE_IDS } from '../types.js';
import { createOwnershipToken } from '../utils/ids.js';
import type { EventService } from './eventService.js';

interface NodeRuntime {
  id: LeaseNodeId;
  available: boolean;
  leaseToken: string | null;
  lastAction: string | null;
}

export class LeaseService {
  private readonly nodes = new Map<LeaseNodeId, NodeRuntime>();
  private simulatorTimer: NodeJS.Timeout | null = null;
  private lastLeader: string | null = null;

  constructor(
    private readonly redis: Redis,
    private readonly events: EventService,
  ) {
    for (const id of LEASE_NODE_IDS) {
      this.nodes.set(id, { id, available: true, leaseToken: null, lastAction: null });
    }
  }

  async acquire(nodeId: LeaseNodeId, ttlMs = config.leaseDefaultTtlMs): Promise<{
    result: 'ACQUIRED' | 'ALREADY_LOCKED';
    nodeId: LeaseNodeId;
    leaseToken?: string;
    remainingTtlMs: number;
    leaderId: string | null;
  }> {
    const node = this.requireNode(nodeId);
    if (!node.available) {
      throw new AppError(409, 'NODE_UNAVAILABLE', `${nodeId} is unavailable`);
    }

    const leaseToken = createOwnershipToken();
    const acquired = await this.redis.set(config.leaseKey, leaseToken, 'PX', ttlMs, 'NX');
    if (acquired !== 'OK') {
      const snapshot = await this.getSnapshot();
      node.lastAction = 'acquire-rejected';
      await this.events.record('LOCK_REJECTED', `${nodeId} failed to acquire leadership`, {
        workerId: nodeId,
        payload: { leaderId: snapshot.leaderId, remainingTtlMs: snapshot.remainingTtlMs },
      });
      return {
        result: 'ALREADY_LOCKED',
        nodeId,
        remainingTtlMs: snapshot.remainingTtlMs,
        leaderId: snapshot.leaderId,
      };
    }

    await this.redis.hset(config.leaseMetaKey, {
      leaderId: nodeId,
      acquiredAt: String(Date.now()),
      ttlMs: String(ttlMs),
    });
    await this.redis.pexpire(config.leaseMetaKey, ttlMs);
    node.leaseToken = leaseToken;
    node.lastAction = 'acquired';
    this.lastLeader = nodeId;

    await this.events.record('LEASE_ACQUIRED', `${nodeId} acquired the leader lease`, {
      workerId: nodeId,
      payload: { ttlMs },
    });
    await this.events.record('LEADER_ELECTED', `${nodeId} is the current leader`, {
      workerId: nodeId,
      payload: { ttlMs },
    });

    const remainingTtlMs = await this.redis.pttl(config.leaseKey);
    return {
      result: 'ACQUIRED',
      nodeId,
      leaseToken,
      remainingTtlMs: remainingTtlMs > 0 ? remainingTtlMs : ttlMs,
      leaderId: nodeId,
    };
  }

  async renew(nodeId: LeaseNodeId, leaseToken: string, ttlMs = config.leaseDefaultTtlMs): Promise<{
    result: 'RENEWED' | 'NOT_OWNER' | 'EXPIRED';
    remainingTtlMs: number;
  }> {
    const node = this.requireNode(nodeId);
    const code = await this.redis.renewLock(config.leaseKey, config.leaseMetaKey, leaseToken, String(ttlMs));
    if (code === 1) {
      node.leaseToken = leaseToken;
      node.lastAction = 'renewed';
      await this.redis.hset(config.leaseMetaKey, { ttlMs: String(ttlMs), leaderId: nodeId });
      const remainingTtlMs = await this.redis.pttl(config.leaseKey);
      await this.events.record('LEASE_RENEWED', `${nodeId} renewed the leader lease`, {
        workerId: nodeId,
        payload: { remainingTtlMs, ttlMs },
      });
      return { result: 'RENEWED', remainingTtlMs: remainingTtlMs > 0 ? remainingTtlMs : ttlMs };
    }
    if (code === 0) {
      node.leaseToken = null;
      node.lastAction = 'renew-expired';
      await this.events.record('LEASE_EXPIRED', `Leader lease expired before ${nodeId} could renew`, {
        workerId: nodeId,
      });
      return { result: 'EXPIRED', remainingTtlMs: 0 };
    }
    node.lastAction = 'renew-rejected';
    return { result: 'NOT_OWNER', remainingTtlMs: (await this.redis.pttl(config.leaseKey)) || 0 };
  }

  async release(nodeId: LeaseNodeId, leaseToken: string): Promise<{ result: 'RELEASED' | 'NOT_OWNER' | 'EXPIRED' }> {
    const node = this.requireNode(nodeId);
    const code = await this.redis.releaseLock(config.leaseKey, config.leaseMetaKey, leaseToken);
    if (code === 1) {
      node.leaseToken = null;
      node.lastAction = 'released';
      this.lastLeader = null;
      await this.events.record('LEASE_RELEASED', `${nodeId} released the leader lease`, { workerId: nodeId });
      return { result: 'RELEASED' };
    }
    if (code === 0) {
      node.leaseToken = null;
      return { result: 'EXPIRED' };
    }
    return { result: 'NOT_OWNER' };
  }

  async getSnapshot(): Promise<LeaseSnapshot> {
    const token = await this.redis.get(config.leaseKey);
    const remainingTtlMs = await this.redis.pttl(config.leaseKey);
    const meta = await this.redis.hgetall(config.leaseMetaKey);
    const held = Boolean(token) && remainingTtlMs !== -2;
    const leaderId = held ? (meta.leaderId ?? this.lastLeader) : null;

    if (!held && this.lastLeader) {
      const previous = this.lastLeader;
      this.lastLeader = null;
      await this.events.record('LEASE_EXPIRED', `Leader lease expired for ${previous}`, {
        workerId: previous,
      });
    }

    const history = (await this.events.list(80)).filter((event) =>
      ['LEASE_ACQUIRED', 'LEASE_RENEWED', 'LEASE_RELEASED', 'LEASE_EXPIRED', 'LEADER_ELECTED', 'LEADER_UNAVAILABLE'].includes(
        event.type,
      ),
    );

    return {
      leaderId,
      remainingTtlMs: held && remainingTtlMs > 0 ? remainingTtlMs : 0,
      ttlMs: Number(meta.ttlMs ?? config.leaseDefaultTtlMs),
      leaseHeld: held,
      nodes: LEASE_NODE_IDS.map((id) => {
        const node = this.requireNode(id);
        return { id, available: node.available, lastAction: node.lastAction };
      }),
      history: history.slice(0, 20),
    };
  }

  async markUnavailable(nodeId: LeaseNodeId): Promise<LeaseSnapshot> {
    const node = this.requireNode(nodeId);
    node.available = false;
    node.lastAction = 'unavailable';
    node.leaseToken = null;
    await this.events.record('LEADER_UNAVAILABLE', `${nodeId} became unavailable and stopped renewing`, {
      workerId: nodeId,
    });
    return this.getSnapshot();
  }

  async markAvailable(nodeId: LeaseNodeId): Promise<LeaseSnapshot> {
    const node = this.requireNode(nodeId);
    node.available = true;
    node.lastAction = 'available';
    return this.getSnapshot();
  }

  startSimulator(): void {
    if (this.simulatorTimer) {
      return;
    }
    this.simulatorTimer = setInterval(() => {
      void this.tickSimulator();
    }, 750);
  }

  stopSimulator(): void {
    if (this.simulatorTimer) {
      clearInterval(this.simulatorTimer);
      this.simulatorTimer = null;
    }
  }

  getHeldToken(nodeId: LeaseNodeId): string | null {
    return this.requireNode(nodeId).leaseToken;
  }

  private async tickSimulator(): Promise<void> {
    try {
      const snapshot = await this.getSnapshot();
      if (snapshot.leaseHeld && snapshot.leaderId) {
        const leader = this.nodes.get(snapshot.leaderId as LeaseNodeId);
        if (leader?.available && leader.leaseToken && snapshot.remainingTtlMs < snapshot.ttlMs * 0.55) {
          await this.renew(leader.id, leader.leaseToken, snapshot.ttlMs);
        }
        return;
      }

      for (const id of LEASE_NODE_IDS) {
        const node = this.requireNode(id);
        if (!node.available) {
          continue;
        }
        const result = await this.acquire(id, config.leaseDefaultTtlMs);
        if (result.result === 'ACQUIRED') {
          break;
        }
      }
    } catch (error) {
      console.error('Lease simulator tick failed', error);
    }
  }

  private requireNode(nodeId: LeaseNodeId): NodeRuntime {
    const node = this.nodes.get(nodeId);
    if (!node) {
      throw new AppError(404, 'NODE_NOT_FOUND', `Unknown lease node ${nodeId}`);
    }
    return node;
  }
}

export type { OperationEvent };
