export const EXPORT_FORMATS = ["csv", "json"] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

// queued -> running -> completed, or failed after the last retry. A running
// export goes back to the start of "running" when a retry begins.
export type ExportStatus = "queued" | "running" | "completed" | "failed";

export type NoteExport = {
  id: string;
  userId: string;
  format: ExportFormat;
  status: ExportStatus;
  // Known once the worker starts.
  totalNotes: number | null;
  exportedNotes: number;
  fileKey: string | null;
  fileSize: number | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  // When the file and this record are deleted; null while in progress.
  expiresAt: Date | null;
};

// What the queue carries: the record in PostgreSQL holds everything else.
export type NoteExportJob = {
  exportId: string;
};

export const isInProgress = (status: ExportStatus): boolean =>
  status === "queued" || status === "running";
