import { config } from './config.js';
import { logger } from './logger.js';
import { AssistantApp } from './app.js';
import { createHttpServer } from './web/server.js';
import { closeDb, getDb } from './db/index.js';
import { LogsRepo } from './db/repositories.js';

async function main(): Promise<void> {
  getDb();
  const logs = new LogsRepo();

  if (config.logToDb) {
    logger.on('record', (record) => {
      try {
        logs.insert(record);
      } catch (error) {
        console.error('[logger] could not write log to database', error);
      }
    });
  }

  logger.info('app', 'Starting IMVU Room Assistant', {
    version: config.version,
    env: config.env,
    node: process.version,
  });

  const app = new AssistantApp();
  const server = createHttpServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve());
  });
  logger.info('web', `Dashboard listening on http://${config.host}:${config.port}`);

  await app.start();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('app', `Received ${signal}, shutting down`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await app.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeDb();
      logger.info('app', 'Goodbye');
      process.exit(0);
    } catch (error) {
      logger.error('app', 'Shutdown failed', { message: error instanceof Error ? error.message : String(error) });
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error('process', 'Unhandled rejection', { reason: reason instanceof Error ? reason.message : String(reason) });
  });
  process.on('uncaughtException', (error) => {
    logger.error('process', 'Uncaught exception', { message: error.message, stack: error.stack });
  });
}

main().catch((error) => {
  logger.error('app', 'Fatal startup error', { message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
