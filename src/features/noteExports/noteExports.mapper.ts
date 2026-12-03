import { exportFileName } from "./noteExports.format.js";
import type {
  ExportFormat,
  ExportStatus,
  NoteExport,
} from "./noteExports.types.js";

export type NoteExportResponseDto = {
  id: string;
  format: ExportFormat;
  status: ExportStatus;
  // Null until the worker starts.
  totalNotes: number | null;
  exportedNotes: number;
  fileName: string;
  // Bytes; null until completed.
  fileSize: number | null;
  createdAt: string;
  completedAt: string | null;
  expiresAt: string | null;
};

export const mapNoteExportToResponseDto = (
  noteExport: NoteExport,
): NoteExportResponseDto => ({
  id: noteExport.id,
  format: noteExport.format,
  status: noteExport.status,
  totalNotes: noteExport.totalNotes,
  exportedNotes: noteExport.exportedNotes,
  fileName: exportFileName(noteExport.format, noteExport.createdAt),
  fileSize: noteExport.fileSize,
  createdAt: noteExport.createdAt.toISOString(),
  completedAt: noteExport.completedAt?.toISOString() ?? null,
  expiresAt: noteExport.expiresAt?.toISOString() ?? null,
});
