import type { Database } from "../../infrastructure/database/database.types.js";
import type {
  CompletedExportData,
  NoteExportsRepository,
} from "./noteExports.repository.js";
import type {
  ExportFormat,
  ExportStatus,
  NoteExport,
} from "./noteExports.types.js";

type NoteExportRow = {
  id: string;
  user_id: string;
  format: ExportFormat;
  status: ExportStatus;
  total_notes: number | null;
  exported_notes: number;
  file_key: string | null;
  // bigint arrives as a string.
  file_size: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
  expires_at: Date | null;
};

const COLUMNS = `
  id, user_id, format, status, total_notes, exported_notes, file_key,
  file_size, created_at, updated_at, completed_at, expires_at
`;

const ONE_ACTIVE_PER_USER = "note_exports_one_active_per_user";

const mapRowToDomain = (row: NoteExportRow): NoteExport => ({
  id: row.id,
  userId: row.user_id,
  format: row.format,
  status: row.status,
  totalNotes: row.total_notes,
  exportedNotes: row.exported_notes,
  fileKey: row.file_key,
  fileSize: row.file_size === null ? null : Number(row.file_size),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at,
  expiresAt: row.expires_at,
});

const isActiveExportConflict = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "23505" &&
  "constraint" in error &&
  error.constraint === ONE_ACTIVE_PER_USER;

type CreatePostgresNoteExportsRepositoryDependencies = {
  database: Database;
};

export const createPostgresNoteExportsRepository = ({
  database,
}: CreatePostgresNoteExportsRepositoryDependencies): NoteExportsRepository => {
  const first = (rows: NoteExportRow[]) => {
    const row = rows[0];

    return row ? mapRowToDomain(row) : null;
  };

  const create = async (noteExport: NoteExport) => {
    try {
      const result = await database.query<NoteExportRow>(
        `
          INSERT INTO note_exports (${COLUMNS})
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          RETURNING ${COLUMNS}
        `,
        [
          noteExport.id,
          noteExport.userId,
          noteExport.format,
          noteExport.status,
          noteExport.totalNotes,
          noteExport.exportedNotes,
          noteExport.fileKey,
          noteExport.fileSize,
          noteExport.createdAt,
          noteExport.updatedAt,
          noteExport.completedAt,
          noteExport.expiresAt,
        ],
      );

      return first(result.rows);
    } catch (error) {
      if (isActiveExportConflict(error)) {
        return null;
      }

      throw error;
    }
  };

  const findById = async (userId: string, id: string) => {
    const result = await database.query<NoteExportRow>(
      `SELECT ${COLUMNS} FROM note_exports WHERE id = $1 AND user_id = $2`,
      [id, userId],
    );

    return first(result.rows);
  };

  const findByIdForAnyUser = async (id: string) => {
    const result = await database.query<NoteExportRow>(
      `SELECT ${COLUMNS} FROM note_exports WHERE id = $1`,
      [id],
    );

    return first(result.rows);
  };

  const listRecent = async (userId: string, now: Date, limit: number) => {
    const result = await database.query<NoteExportRow>(
      `
        SELECT ${COLUMNS}
        FROM note_exports
        WHERE user_id = $1 AND (expires_at IS NULL OR expires_at > $2)
        ORDER BY created_at DESC
        LIMIT $3
      `,
      [userId, now, limit],
    );

    return result.rows.map(mapRowToDomain);
  };

  const deleteById = async (id: string) => {
    await database.query("DELETE FROM note_exports WHERE id = $1", [id]);
  };

  const start = async (id: string, totalNotes: number, now: Date) => {
    const result = await database.query<NoteExportRow>(
      `
        UPDATE note_exports
        SET status = 'running', total_notes = $2, exported_notes = 0,
            updated_at = $3
        WHERE id = $1 AND status IN ('queued', 'running')
        RETURNING ${COLUMNS}
      `,
      [id, totalNotes, now],
    );

    return first(result.rows);
  };

  const updateProgress = async (
    id: string,
    exportedNotes: number,
    now: Date,
  ) => {
    await database.query(
      `
        UPDATE note_exports
        SET exported_notes = $2, updated_at = $3
        WHERE id = $1 AND status = 'running'
      `,
      [id, exportedNotes, now],
    );
  };

  const complete = async (id: string, data: CompletedExportData) => {
    const result = await database.query(
      `
        UPDATE note_exports
        SET status = 'completed', file_key = $2, file_size = $3,
            exported_notes = $4, completed_at = $5, updated_at = $5,
            expires_at = $6
        WHERE id = $1 AND status = 'running'
      `,
      [
        id,
        data.fileKey,
        data.fileSize,
        data.exportedNotes,
        data.completedAt,
        data.expiresAt,
      ],
    );

    return (result.rowCount ?? 0) > 0;
  };

  const fail = async (id: string, now: Date, expiresAt: Date) => {
    await database.query(
      `
        UPDATE note_exports
        SET status = 'failed', updated_at = $2, expires_at = $3
        WHERE id = $1 AND status IN ('queued', 'running')
      `,
      [id, now, expiresAt],
    );
  };

  const failStale = async (before: Date, now: Date, expiresAt: Date) => {
    const result = await database.query(
      `
        UPDATE note_exports
        SET status = 'failed', updated_at = $2, expires_at = $3
        WHERE status IN ('queued', 'running') AND updated_at < $1
      `,
      [before, now, expiresAt],
    );

    return result.rowCount ?? 0;
  };

  const findExpired = async (now: Date, limit: number) => {
    const result = await database.query<{
      id: string;
      file_key: string | null;
    }>(
      `
        SELECT id, file_key
        FROM note_exports
        WHERE expires_at <= $1
        ORDER BY expires_at
        LIMIT $2
      `,
      [now, limit],
    );

    return result.rows.map((row) => ({ id: row.id, fileKey: row.file_key }));
  };

  const deleteByIds = async (ids: string[]) => {
    await database.query(
      "DELETE FROM note_exports WHERE id = ANY($1::uuid[])",
      [ids],
    );
  };

  return {
    complete,
    create,
    deleteById,
    deleteByIds,
    fail,
    failStale,
    findById,
    findByIdForAnyUser,
    findExpired,
    listRecent,
    start,
    updateProgress,
  };
};
