import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { config } from '../config.js';
import type { EventService } from '../services/eventService.js';
import type { LeaseService } from '../services/leaseService.js';
import type { LockService } from '../services/lockService.js';
import type { MetricsService } from '../services/metricsService.js';
import type { WorkerManager } from '../services/workerManager.js';
import type { InventoryService } from '../services/inventoryService.js';

export interface RealtimeHub {
  io: Server;
  broadcastSnapshot: () => Promise<void>;
  stop: () => void;
}

export function createRealtimeHub(
  server: HttpServer,
  deps: {
    events: EventService;
    locks: LockService;
    workers: WorkerManager;
    leases: LeaseService;
    metrics: MetricsService;
    inventory: InventoryService;
  },
): RealtimeHub {
  const io = new Server(server, {
    cors: {
      origin: config.corsOrigin.split(',').map((value) => value.trim()),
      methods: ['GET', 'POST'],
    },
  });

  const broadcastSnapshot = async (): Promise<void> => {
    const [locks, metrics, leases, products, events] = await Promise.all([
      deps.locks.getAllLocks(),
      deps.metrics.snapshot(),
      deps.leases.getSnapshot(),
      deps.inventory.listProducts(),
      deps.events.list(80),
    ]);
    io.emit('snapshot', {
      workers: deps.workers.list(),
      locks,
      metrics,
      leases,
      products,
      events,
    });
  };

  deps.events.onEvent((event) => {
    io.emit('event', event);
    void broadcastSnapshot();
  });

  io.on('connection', (socket) => {
    void broadcastSnapshot();
    socket.on('request:snapshot', () => {
      void broadcastSnapshot();
    });
  });

  const interval = setInterval(() => {
    void deps.locks.detectExpirations().then(() => broadcastSnapshot());
  }, 500);

  return {
    io,
    broadcastSnapshot,
    stop: () => {
      clearInterval(interval);
      io.close();
    },
  };
}
