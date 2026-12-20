import { createServer } from 'node:http';
import { createApp } from './app.js';
import { createContext, shutdownContext } from './bootstrap.js';
import { config } from './config.js';
import { createRealtimeHub } from './realtime/socket.js';

async function main(): Promise<void> {
  const ctx = await createContext();
  const app = createApp(ctx);
  const server = createServer(app);
  const realtime = createRealtimeHub(server, ctx);

  server.listen(config.port, () => {
    console.log(`Distributed Lock Manager API listening on port ${config.port}`);
  });

  const shutdown = async (): Promise<void> => {
    realtime.stop();
    server.close();
    await shutdownContext(ctx);
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((error: unknown) => {
  console.error('Failed to start backend', error);
  process.exit(1);
});
