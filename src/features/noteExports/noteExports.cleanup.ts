import type { Logger } from "../../infrastructure/createLogger.js";
import type { FileStorage } from "../../infrastructure/storage/fileStorage.js";
import type { NoteExportsRepository } from "./noteExports.repository.js";

export type NoteExportCleanup = {
  // Stops the schedule and waits for a run in progress.
  stop(): Promise<void>;
};

type StartNoteExportCleanupOptions = {
  noteExportsRepository: NoteExportsRepository;
  storage: FileStorage;
  logger: Logger;
  intervalMs: number;
  // An export in progress that hasn't reported for this long is failed.
  staleAfterMs: number;
  retentionMs: number;
};

const BATCH_SIZE = 100;

// Runs in the worker, now and then every `intervalMs`:
// - fails exports whose worker died without the queue noticing, so the user
//   can start a new one;
// - deletes expired exports, file first, so no file outlives its record.
// Several workers running it at once is harmless: each step skips what
// another already did.
export const startNoteExportCleanup = ({
  noteExportsRepository,
  storage,
  logger,
  intervalMs,
  staleAfterMs,
  retentionMs,
}: StartNoteExportCleanupOptions): NoteExportCleanup => {
  let running: Promise<void> | null = null;

  const cleanUp = async () => {
    const now = new Date();

    const failed = await noteExportsRepository.failStale(
      new Date(now.getTime() - staleAfterMs),
      now,
      new Date(now.getTime() + retentionMs),
    );

    if (failed > 0) {
      logger.warn("Stuck note exports marked as failed", { failed });
    }

    let deleted = 0;

    for (;;) {
      const expired = await noteExportsRepository.findExpired(now, BATCH_SIZE);

      for (const { fileKey } of expired) {
        if (fileKey) {
          await storage.remove(fileKey);
        }
      }

      if (expired.length > 0) {
        await noteExportsRepository.deleteByIds(expired.map(({ id }) => id));
        deleted += expired.length;
      }

      if (expired.length < BATCH_SIZE) {
        break;
      }
    }

    if (deleted > 0) {
      logger.info("Expired note exports deleted", { deleted });
    }
  };

  const run = (): void => {
    if (running) {
      return;
    }

    running = cleanUp()
      .catch((error: unknown) => {
        // Retried at the next tick; it must not crash the worker.
        logger.error("Note export cleanup failed", { error });
      })
      .finally(() => {
        running = null;
      });
  };

  run();

  const timer = setInterval(run, intervalMs).unref();

  return {
    stop: async () => {
      clearInterval(timer);

      await running;
    },
  };
};
