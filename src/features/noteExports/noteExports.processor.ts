import type { Logger } from "../../infrastructure/createLogger.js";
import type { JobContext } from "../../infrastructure/queue/jobQueue.js";
import type { FileStorage } from "../../infrastructure/storage/fileStorage.js";
import type { NotesRepository } from "../notes/notes.repository.js";
import type { Note, NotesPosition } from "../notes/notes.types.js";
import { EXPORT_FILE_TYPES, formatNotes } from "./noteExports.format.js";
import type { NoteExportsRepository } from "./noteExports.repository.js";
import { isInProgress, type NoteExportJob } from "./noteExports.types.js";

export type ProcessNoteExport = (
  job: NoteExportJob,
  context: JobContext,
) => Promise<void>;

// Reads all of a user's notes, oldest first, `batchSize` at a time. Each
// batch continues right after the previous one's last note (keyset
// pagination), so every query is a short index lookup however many notes
// there are: no long-running query, no connection held between batches.
//
// Notes created or edited while the export runs may or may not be included,
// but none is skipped or repeated: created_at never changes.
async function* readAllNotes(
  notesRepository: NotesRepository,
  userId: string,
  batchSize: number,
): AsyncGenerator<Note[]> {
  let position: NotesPosition = { kind: "page", page: 1 };

  for (;;) {
    const { items, hasMore } = await notesRepository.findMany(userId, {
      sortBy: "createdAt",
      sortOrder: "asc",
      pageSize: batchSize,
      position,
    });

    if (items.length > 0) {
      yield items;
    }

    const last = items.at(-1);

    if (!hasMore || !last) {
      return;
    }

    position = {
      kind: "after",
      value: last.createdAt.toISOString(),
      id: last.id,
    };
  }
}

type CreateNoteExportProcessorDependencies = {
  noteExportsRepository: NoteExportsRepository;
  notesRepository: NotesRepository;
  storage: FileStorage;
  logger: Logger;
  batchSize: number;
  // How long a finished (or failed) export is kept.
  retentionMs: number;
  now?: () => Date;
};

// Runs one export job: writes the file batch by batch, recording progress
// after each batch so the user can watch it, then marks the export done.
export const createNoteExportProcessor = ({
  noteExportsRepository,
  notesRepository,
  storage,
  logger,
  batchSize,
  retentionMs,
  now = () => new Date(),
}: CreateNoteExportProcessorDependencies): ProcessNoteExport => {
  const expiresFrom = (date: Date) => new Date(date.getTime() + retentionMs);

  const run = async (exportId: string) => {
    const found = await noteExportsRepository.findByIdForAnyUser(exportId);

    // Deleted, or already finished by an earlier attempt.
    if (!found || !isInProgress(found.status)) {
      logger.info("Note export skipped: no longer in progress", { exportId });

      return;
    }

    const startedAt = Date.now();
    const totalNotes = await notesRepository.countMany(
      found.userId,
      {},
      Number.MAX_SAFE_INTEGER,
    );

    const started = await noteExportsRepository.start(
      exportId,
      totalNotes,
      now(),
    );

    if (!started) {
      return;
    }

    let exportedNotes = 0;

    // Records progress once a batch has been turned into text and handed
    // to the file.
    async function* batchesWithProgress(): AsyncGenerator<Note[]> {
      for await (const notes of readAllNotes(
        notesRepository,
        started!.userId,
        batchSize,
      )) {
        yield notes;

        exportedNotes += notes.length;
        await noteExportsRepository.updateProgress(
          exportId,
          exportedNotes,
          now(),
        );
      }
    }

    const fileKey = `${exportId}.${EXPORT_FILE_TYPES[started.format].extension}`;
    const fileSize = await storage.write(
      fileKey,
      formatNotes(started.format, batchesWithProgress()),
    );

    const completedAt = now();
    const completed = await noteExportsRepository.complete(exportId, {
      fileKey,
      fileSize,
      exportedNotes,
      completedAt,
      expiresAt: expiresFrom(completedAt),
    });

    if (!completed) {
      // Failed by the cleanup or deleted meanwhile: nobody can download it.
      await storage.remove(fileKey);

      return;
    }

    logger.info("Note export completed", {
      exportId,
      format: started.format,
      notes: exportedNotes,
      bytes: fileSize,
      durationMs: Date.now() - startedAt,
    });
  };

  return async ({ exportId }, { attempt, isFinalAttempt }) => {
    try {
      await run(exportId);
    } catch (error) {
      if (isFinalAttempt) {
        const failedAt = now();

        try {
          await noteExportsRepository.fail(
            exportId,
            failedAt,
            expiresFrom(failedAt),
          );
        } catch (failError) {
          // The cleanup marks it failed later instead.
          logger.error("Could not mark note export as failed", {
            exportId,
            error: failError,
          });
        }

        logger.error("Note export failed", { exportId, attempt, error });
      }

      // Lets the queue retry it, or record the failure.
      throw error;
    }
  };
};
