import type { DbPool } from '../db/pool.js';
import { config } from '../config.js';
import type { EventType, OperationEvent } from '../types.js';
import { createEventId } from '../utils/ids.js';

export type EventListener = (event: OperationEvent) => void;

export class EventService {
  private readonly memory: OperationEvent[] = [];
  private readonly listeners = new Set<EventListener>();

  constructor(private readonly pool: DbPool) {}

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async record(
    type: EventType,
    message: string,
    options: {
      resourceId?: string | null;
      workerId?: string | null;
      payload?: Record<string, unknown>;
    } = {},
  ): Promise<OperationEvent> {
    const event: OperationEvent = {
      id: createEventId(),
      type,
      resourceId: options.resourceId ?? null,
      workerId: options.workerId ?? null,
      message,
      payload: options.payload ?? {},
      createdAt: new Date().toISOString(),
    };

    this.memory.unshift(event);
    if (this.memory.length > config.eventLogLimit) {
      this.memory.length = config.eventLogLimit;
    }

    try {
      await this.pool.query(
        `
        INSERT INTO operation_events (type, resource_id, worker_id, message, payload)
        VALUES ($1, $2, $3, $4, $5::jsonb)
        `,
        [event.type, event.resourceId, event.workerId, event.message, JSON.stringify(event.payload)],
      );
    } catch (error) {
      console.error('Failed to persist operation event', error);
    }

    for (const listener of this.listeners) {
      listener(event);
    }

    return event;
  }

  async list(limit = 100): Promise<OperationEvent[]> {
    const capped = Math.min(Math.max(limit, 1), config.eventLogLimit);
    try {
      const result = await this.pool.query<{
        id: string;
        type: EventType;
        resource_id: string | null;
        worker_id: string | null;
        message: string;
        payload: Record<string, unknown>;
        created_at: Date;
      }>(
        `
        SELECT id, type, resource_id, worker_id, message, payload, created_at
        FROM operation_events
        ORDER BY created_at DESC
        LIMIT $1
        `,
        [capped],
      );
      if (result.rows.length > 0) {
        return result.rows.map((row) => ({
          id: row.id,
          type: row.type,
          resourceId: row.resource_id,
          workerId: row.worker_id,
          message: row.message,
          payload: row.payload ?? {},
          createdAt: new Date(row.created_at).toISOString(),
        }));
      }
    } catch (error) {
      console.error('Failed to read operation events from PostgreSQL', error);
    }
    return this.memory.slice(0, capped);
  }

  recentByType(types: EventType[], limit = 40): OperationEvent[] {
    return this.memory.filter((event) => types.includes(event.type)).slice(0, limit);
  }
}
