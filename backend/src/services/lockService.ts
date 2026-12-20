import type { Redis } from 'ioredis';
import { config } from '../config.js';
import type {
  AcquireLockResult,
  LockRecord,
  ReleaseLockResult,
  RenewLockResult,
} from '../types.js';
import { createOwnershipToken } from '../utils/ids.js';
import type { EventService } from './eventService.js';
import type { FencingService } from './fencingService.js';

interface LockMeta {
  ownerId: string;
  fencingToken: number;
  acquiredAt: number;
  ttlMs: number;
}

export class LockService {
  private expiredCount = 0;
  private readonly knownLocks = new Map<string, LockMeta & { resourceId: string }>();

  constructor(
    private readonly redis: Redis,
    private readonly fencing: FencingService,
    private readonly events: EventService,
  ) {}

  lockKey(resourceId: string): string {
    return `${config.lockKeyPrefix}${resourceId}`;
  }

  metaKey(resourceId: string): string {
    return `${config.lockMetaPrefix}${resourceId}`;
  }

  getExpiredCount(): number {
    return this.expiredCount;
  }

  async acquireLock(
    resourceId: string,
    ownerId: string,
    ttlMs = config.lockDefaultTtlMs,
    options: { recordRejection?: boolean } = {},
  ): Promise<AcquireLockResult> {
    const ownerToken = createOwnershipToken();
    const lockKey = this.lockKey(resourceId);
    const metaKey = this.metaKey(resourceId);

    const acquired = await this.redis.set(lockKey, ownerToken, 'PX', ttlMs, 'NX');
    if (acquired !== 'OK') {
      const status = await this.getLockStatus(resourceId);
      if (options.recordRejection !== false) {
        await this.events.record('LOCK_REJECTED', `Lock rejected for ${resourceId}`, {
          resourceId,
          workerId: ownerId,
          payload: { ownerId, remainingTtlMs: status?.remainingTtlMs ?? 0 },
        });
      }
      return {
        result: 'ALREADY_LOCKED',
        resourceId,
        ownerId: status?.ownerId ?? null,
        fencingToken: status?.fencingToken ?? null,
        remainingTtlMs: status?.remainingTtlMs ?? 0,
      };
    }

    let fencingToken: number;
    try {
      fencingToken = await this.fencing.issueNextToken(resourceId);
    } catch (error) {
      await this.redis.releaseLock(lockKey, metaKey, ownerToken);
      throw error;
    }

    const acquiredAt = Date.now();
    const meta: LockMeta = { ownerId, fencingToken, acquiredAt, ttlMs };
    await this.redis.hset(metaKey, {
      ownerId,
      fencingToken: String(fencingToken),
      acquiredAt: String(acquiredAt),
      ttlMs: String(ttlMs),
    });
    await this.redis.pexpire(metaKey, ttlMs);
    await this.redis.hincrby(config.metricsKey, 'totalLockAcquisitions', 1);
    await this.redis.hincrby(config.metricsKey, 'fencingTokensIssued', 1);

    this.knownLocks.set(resourceId, { resourceId, ...meta });

    await this.events.record('LOCK_ACQUIRED', `${ownerId} acquired ${resourceId}`, {
      resourceId,
      workerId: ownerId,
      payload: { ownerId, fencingToken, ttlMs },
    });
    await this.events.record('FENCING_TOKEN_ISSUED', `Fencing token ${fencingToken} issued for ${resourceId}`, {
      resourceId,
      workerId: ownerId,
      payload: { fencingToken, ownerId },
    });

    const remainingTtlMs = await this.redis.pttl(lockKey);
    return {
      result: 'ACQUIRED',
      resourceId,
      ownerId,
      ownerToken,
      fencingToken,
      ttlMs,
      remainingTtlMs: remainingTtlMs > 0 ? remainingTtlMs : ttlMs,
    };
  }

  async releaseLock(resourceId: string, ownerToken: string): Promise<ReleaseLockResult> {
    const code = await this.redis.releaseLock(this.lockKey(resourceId), this.metaKey(resourceId), ownerToken);
    if (code === 1) {
      const previous = this.knownLocks.get(resourceId);
      this.knownLocks.delete(resourceId);
      await this.events.record('LOCK_RELEASED', `Lock released for ${resourceId}`, {
        resourceId,
        workerId: previous?.ownerId ?? null,
        payload: { ownerId: previous?.ownerId ?? null },
      });
      return { result: 'RELEASED', resourceId };
    }
    if (code === 0) {
      await this.markExpiredIfKnown(resourceId);
      return { result: 'EXPIRED', resourceId };
    }
    await this.events.record('LOCK_REJECTED', `Release rejected for ${resourceId}: token is not the owner`, {
      resourceId,
      payload: { reason: 'NOT_OWNER' },
    });
    return { result: 'NOT_OWNER', resourceId };
  }

  async renewLock(resourceId: string, ownerToken: string, ttlMs = config.lockDefaultTtlMs): Promise<RenewLockResult> {
    const code = await this.redis.renewLock(
      this.lockKey(resourceId),
      this.metaKey(resourceId),
      ownerToken,
      String(ttlMs),
    );
    if (code === 1) {
      const known = this.knownLocks.get(resourceId);
      if (known) {
        known.ttlMs = ttlMs;
      }
      await this.redis.hset(this.metaKey(resourceId), { ttlMs: String(ttlMs) });
      const remainingTtlMs = await this.redis.pttl(this.lockKey(resourceId));
      await this.events.record('LOCK_RENEWED', `Lock renewed for ${resourceId}`, {
        resourceId,
        workerId: known?.ownerId ?? null,
        payload: { ttlMs, remainingTtlMs },
      });
      return { result: 'RENEWED', resourceId, remainingTtlMs: remainingTtlMs > 0 ? remainingTtlMs : ttlMs };
    }
    if (code === 0) {
      await this.markExpiredIfKnown(resourceId);
      return { result: 'EXPIRED', resourceId, remainingTtlMs: 0 };
    }
    await this.events.record('LOCK_REJECTED', `Renew rejected for ${resourceId}: token is not the owner`, {
      resourceId,
      payload: { reason: 'NOT_OWNER' },
    });
    return { result: 'NOT_OWNER', resourceId, remainingTtlMs: (await this.getLockStatus(resourceId))?.remainingTtlMs ?? 0 };
  }

  async getLockStatus(resourceId: string): Promise<LockRecord | null> {
    const lockKey = this.lockKey(resourceId);
    const token = await this.redis.get(lockKey);
    const remainingTtlMs = await this.redis.pttl(lockKey);

    if (!token || remainingTtlMs === -2) {
      await this.markExpiredIfKnown(resourceId);
      return null;
    }

    const meta = await this.readMeta(resourceId);
    return {
      resourceId,
      ownerId: meta?.ownerId ?? 'unknown',
      fencingToken: meta?.fencingToken ?? 0,
      acquiredAt: meta?.acquiredAt ?? Date.now(),
      ttlMs: meta?.ttlMs ?? Math.max(remainingTtlMs, 0),
      remainingTtlMs: remainingTtlMs > 0 ? remainingTtlMs : 0,
      status: 'HELD',
    };
  }

  async getAllLocks(): Promise<LockRecord[]> {
    const keys = await this.scanKeys(`${config.lockKeyPrefix}*`);
    const locks: LockRecord[] = [];
    const live = new Set<string>();

    for (const key of keys) {
      const resourceId = key.slice(config.lockKeyPrefix.length);
      const status = await this.getLockStatus(resourceId);
      if (status) {
        locks.push(status);
        live.add(resourceId);
      }
    }

    for (const resourceId of [...this.knownLocks.keys()]) {
      if (!live.has(resourceId)) {
        await this.markExpiredIfKnown(resourceId);
      }
    }

    return locks.sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  }

  async detectExpirations(): Promise<string[]> {
    const expired: string[] = [];
    for (const resourceId of [...this.knownLocks.keys()]) {
      const ttl = await this.redis.pttl(this.lockKey(resourceId));
      if (ttl === -2) {
        await this.markExpiredIfKnown(resourceId);
        expired.push(resourceId);
      }
    }
    return expired;
  }

  private async readMeta(resourceId: string): Promise<LockMeta | null> {
    const raw = await this.redis.hgetall(this.metaKey(resourceId));
    if (!raw.ownerId) {
      return this.knownLocks.get(resourceId) ?? null;
    }
    return {
      ownerId: raw.ownerId,
      fencingToken: Number(raw.fencingToken ?? 0),
      acquiredAt: Number(raw.acquiredAt ?? Date.now()),
      ttlMs: Number(raw.ttlMs ?? 0),
    };
  }

  private async markExpiredIfKnown(resourceId: string): Promise<void> {
    const known = this.knownLocks.get(resourceId);
    if (!known) {
      return;
    }
    this.knownLocks.delete(resourceId);
    this.expiredCount += 1;
    await this.redis.hincrby(config.metricsKey, 'expiredLocks', 1);
    await this.events.record('LOCK_EXPIRED', `Lock expired for ${resourceId}`, {
      resourceId,
      workerId: known.ownerId,
      payload: { ownerId: known.ownerId, fencingToken: known.fencingToken },
    });
  }

  private async scanKeys(pattern: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await this.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = next;
      keys.push(...batch);
    } while (cursor !== '0');
    return keys;
  }
}
