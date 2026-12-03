import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createNoteExportProcessor } from "../../features/noteExports/noteExports.processor.js";
import type { NoteExportsRepository } from "../../features/noteExports/noteExports.repository.js";
import type { NoteExport } from "../../features/noteExports/noteExports.types.js";
import type { NotesRepository } from "../../features/notes/notes.repository.js";
import type {
  Note,
  NotesQueryOptions,
} from "../../features/notes/notes.types.js";
import { createLocalFileStorage } from "../../infrastructure/storage/fileStorage.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

const USER_ID = "user-1";
const EXPORT_ID = "3f2b8c1e-6d4a-4e9b-9a7c-2d1e0f5b6a71";
const NOW = new Date("2026-12-02T12:00:00.000Z");
const RETENTION_MS = 24 * 60 * 60 * 1000;
const FIRST_ATTEMPT = { attempt: 1, isFinalAttempt: false };
const FINAL_ATTEMPT = { attempt: 3, isFinalAttempt: true };

const queuedExport = (overrides: Partial<NoteExport> = {}): NoteExport => ({
  id: EXPORT_ID,
  userId: USER_ID,
  format: "json",
  status: "queued",
  totalNotes: null,
  exportedNotes: 0,
  fileKey: null,
  fileSize: null,
  createdAt: NOW,
  updatedAt: NOW,
  completedAt: null,
  expiresAt: null,
  ...overrides,
});

// Five notes a second apart, the oldest first.
const NOTES: Note[] = Array.from({ length: 5 }, (_, index) => ({
  id: `00000000-0000-4000-8000-00000000000${index}`,
  userId: USER_ID,
  title: `Note ${index}`,
  content: "Content",
  createdAt: new Date(NOW.getTime() + index * 1000),
  updatedAt: new Date(NOW.getTime() + index * 1000),
}));

// Serves NOTES like the PostgreSQL repository: in createdAt order, after
// the given note, one page at a time.
const createNotesRepository = () => {
  const findMany = vi.fn((_userId: string, options: NotesQueryOptions) => {
    const { position, pageSize } = options;
    const start =
      position.kind === "after"
        ? NOTES.findIndex((note) => note.id === position.id) + 1
        : 0;
    const items = NOTES.slice(start, start + pageSize);

    return Promise.resolve({
      items,
      hasMore: start + pageSize < NOTES.length,
    });
  });

  return {
    countMany: vi.fn().mockResolvedValue(NOTES.length),
    create: vi.fn(),
    deleteById: vi.fn(),
    findMany,
    findById: vi.fn(),
    update: vi.fn(),
  } satisfies NotesRepository;
};

const createExportsRepository = () =>
  ({
    create: vi.fn(),
    findById: vi.fn(),
    findByIdForAnyUser: vi.fn().mockResolvedValue(queuedExport()),
    listRecent: vi.fn(),
    deleteById: vi.fn(),
    start: vi.fn((_id: string, totalNotes: number) =>
      Promise.resolve(queuedExport({ status: "running", totalNotes })),
    ),
    updateProgress: vi.fn(),
    complete: vi.fn().mockResolvedValue(true),
    fail: vi.fn(),
    failStale: vi.fn(),
    findExpired: vi.fn(),
    deleteByIds: vi.fn(),
  }) satisfies NoteExportsRepository;

describe("note export processor", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "export-processor-test-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const createProcessor = () => {
    const noteExportsRepository = createExportsRepository();
    const notesRepository = createNotesRepository();
    const storage = createLocalFileStorage({ directory });
    const logger = createTestLogger();

    const process = createNoteExportProcessor({
      noteExportsRepository,
      notesRepository,
      storage,
      logger,
      batchSize: 2,
      retentionMs: RETENTION_MS,
      now: () => NOW,
    });

    return { process, noteExportsRepository, notesRepository, logger };
  };

  it("writes every note in batches and records progress after each", async () => {
    const { process, noteExportsRepository, notesRepository } =
      createProcessor();

    await process({ exportId: EXPORT_ID }, FIRST_ATTEMPT);

    expect(noteExportsRepository.start).toHaveBeenCalledWith(EXPORT_ID, 5, NOW);
    // 2 + 2 + 1 notes: three short queries, each after the previous one.
    expect(notesRepository.findMany).toHaveBeenCalledTimes(3);
    expect(notesRepository.findMany.mock.calls[1]![1].position).toEqual({
      kind: "after",
      value: NOTES[1]!.createdAt.toISOString(),
      id: NOTES[1]!.id,
    });
    expect(noteExportsRepository.updateProgress).toHaveBeenNthCalledWith(
      1,
      EXPORT_ID,
      2,
      NOW,
    );
    expect(noteExportsRepository.updateProgress).toHaveBeenNthCalledWith(
      2,
      EXPORT_ID,
      4,
      NOW,
    );
    expect(noteExportsRepository.updateProgress).toHaveBeenLastCalledWith(
      EXPORT_ID,
      5,
      NOW,
    );

    const fileKey = `${EXPORT_ID}.json`;
    const written = await readFile(path.join(directory, fileKey), "utf8");

    const exported = JSON.parse(written) as Note[];

    expect(exported.map((note) => note.id)).toEqual(
      NOTES.map((note) => note.id),
    );
    expect(noteExportsRepository.complete).toHaveBeenCalledWith(EXPORT_ID, {
      fileKey,
      fileSize: Buffer.byteLength(written),
      exportedNotes: 5,
      completedAt: NOW,
      expiresAt: new Date(NOW.getTime() + RETENTION_MS),
    });
  });

  it.each(["completed", "failed"] as const)(
    "does nothing for an export already %s",
    async (status) => {
      const { process, noteExportsRepository } = createProcessor();
      noteExportsRepository.findByIdForAnyUser.mockResolvedValue(
        queuedExport({ status }),
      );

      await process({ exportId: EXPORT_ID }, FIRST_ATTEMPT);

      expect(noteExportsRepository.start).not.toHaveBeenCalled();
      expect(await readdir(directory)).toEqual([]);
    },
  );

  it("leaves a failed attempt to the retry, and fails the export on the last one", async () => {
    const { process, noteExportsRepository, notesRepository } =
      createProcessor();
    notesRepository.findMany.mockRejectedValue(new Error("Database is down"));

    await expect(
      process({ exportId: EXPORT_ID }, FIRST_ATTEMPT),
    ).rejects.toThrow("Database is down");
    expect(noteExportsRepository.fail).not.toHaveBeenCalled();

    await expect(
      process({ exportId: EXPORT_ID }, FINAL_ATTEMPT),
    ).rejects.toThrow("Database is down");
    expect(noteExportsRepository.fail).toHaveBeenCalledWith(
      EXPORT_ID,
      NOW,
      new Date(NOW.getTime() + RETENTION_MS),
    );
    // No half-written file is left behind.
    expect(await readdir(directory)).toEqual([]);
  });

  it("removes the file when the export stopped running meanwhile", async () => {
    const { process, noteExportsRepository } = createProcessor();
    noteExportsRepository.complete.mockResolvedValue(false);

    await process({ exportId: EXPORT_ID }, FIRST_ATTEMPT);

    expect(await readdir(directory)).toEqual([]);
  });
});
