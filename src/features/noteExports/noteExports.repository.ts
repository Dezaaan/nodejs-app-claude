import type { NoteExport } from "./noteExports.types.js";

export type CompletedExportData = {
  fileKey: string;
  fileSize: number;
  exportedNotes: number;
  completedAt: Date;
  expiresAt: Date;
};

export type NoteExportsRepository = {
  // Null when the user already has an export in progress.
  create(noteExport: NoteExport): Promise<NoteExport | null>;

  // Scoped to the user: anyone else's export is reported as missing.
  findById(userId: string, id: string): Promise<NoteExport | null>;

  // For the worker and signed downloads, which don't act as a user.
  findByIdForAnyUser(id: string): Promise<NoteExport | null>;

  // Exports in progress and those not yet expired, newest first.
  listRecent(userId: string, now: Date, limit: number): Promise<NoteExport[]>;

  deleteById(id: string): Promise<void>;

  // Marks a queued or running export as running from the start, with its
  // total. Null when it is no longer in progress: the job has nothing to do.
  start(id: string, totalNotes: number, now: Date): Promise<NoteExport | null>;

  updateProgress(id: string, exportedNotes: number, now: Date): Promise<void>;

  // False when the export is no longer running (it was failed by the
  // cleanup or deleted), so its file isn't wanted.
  complete(id: string, data: CompletedExportData): Promise<boolean>;

  fail(id: string, now: Date, expiresAt: Date): Promise<void>;

  // Fails exports in progress that haven't reported since `before`: their
  // worker died without the queue noticing. Returns how many.
  failStale(before: Date, now: Date, expiresAt: Date): Promise<number>;

  findExpired(
    now: Date,
    limit: number,
  ): Promise<{ id: string; fileKey: string | null }[]>;

  deleteByIds(ids: string[]): Promise<void>;
};
