// Runs background jobs: note exports, and the cleanup of expired ones.
// Started apart from the API (npm run dev:worker, node dist/worker.js), so
// a heavy export never slows down requests, and workers scale on their own.
import { createContainer } from "./app/container.js";
import { createConfig } from "./config/config.js";
import { createEnv } from "./config/env.js";
import { createLogger } from "./infrastructure/createLogger.js";
import { startJobWorker } from "./infrastructure/queue/jobQueue.js";
import { NOTE_EXPORTS_QUEUE } from "./features/noteExports/noteExports.feature.js";
import type { NoteExportJob } from "./features/noteExports/noteExports.types.js";

// Longer than the API's: a running export gets time to finish. One still
// running after this is picked up again by another worker (BullMQ notices
// the stopped job) and restarts from the beginning.
const SHUTDOWN_TIMEOUT_MS = 30_000;

const start = async (): Promise<void> => {
  const config = createConfig(createEnv());
  const container = createContainer(config);
  const { database, redis, logger } = container.infrastructure;
  const { noteExports } = container.features;

  await database.healthCheck();

  const worker = startJobWorker<NoteExportJob>({
    name: NOTE_EXPORTS_QUEUE,
    url: config.queue.url,
    concurrency: config.exports.workerConcurrency,
    logger,
    process: noteExports.processExport,
  });

  const cleanup = noteExports.startCleanup();

  logger.info("Worker started", {
    queue: NOTE_EXPORTS_QUEUE,
    concurrency: config.exports.workerConcurrency,
    environment: config.app.environment,
  });

  let isShuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info("Worker shutdown started", { signal });

    setTimeout(() => {
      logger.error("Worker shutdown timed out, forcing exit", {
        timeoutMs: SHUTDOWN_TIMEOUT_MS,
      });

      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    try {
      // Waits for running jobs, then the cleanup, before closing the
      // connections they use.
      await worker.close();
      await cleanup.stop();
      await Promise.all([
        noteExports.jobs.close(),
        database.close(),
        redis.close(),
      ]);

      logger.info("Worker stopped successfully");

      process.exit(0);
    } catch (error) {
      logger.error("Failed during worker shutdown", { error });

      process.exit(1);
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
};

start().catch((error: unknown) => {
  createLogger({ level: "error" }).error("Worker failed to start", { error });

  process.exit(1);
});
