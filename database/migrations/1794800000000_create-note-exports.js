// One row per export a user asks for. The file itself is written by the
// worker into file storage; this row tracks the job's progress so the API
// can answer "how far along is my export?" from any app copy.
export const up = (pgm) => {
  pgm.createTable("note_exports", {
    id: { type: "uuid", primaryKey: true },
    user_id: {
      type: "uuid",
      notNull: true,
      references: "users",
      onDelete: "CASCADE",
    },
    format: {
      type: "varchar(10)",
      notNull: true,
      check: "format IN ('csv', 'json')",
    },
    status: {
      type: "varchar(20)",
      notNull: true,
      check: "status IN ('queued', 'running', 'completed', 'failed')",
    },
    // Set when the worker starts; null while queued.
    total_notes: { type: "integer" },
    exported_notes: { type: "integer", notNull: true, default: 0 },
    // Where the finished file is stored, and its size in bytes.
    file_key: { type: "text" },
    file_size: { type: "bigint" },
    created_at: { type: "timestamptz", notNull: true },
    // Moves with every progress update, so a job that stopped reporting can
    // be told apart from one that is still working.
    updated_at: { type: "timestamptz", notNull: true },
    completed_at: { type: "timestamptz" },
    // After this the file and the row are deleted. Null while in progress.
    expires_at: { type: "timestamptz" },
  });

  // The user's recent exports, newest first.
  pgm.createIndex("note_exports", [
    "user_id",
    { name: "created_at", sort: "DESC" },
  ]);

  // At most one export in progress per user. The database enforces it, so
  // two requests at the same moment can't both start one.
  pgm.createIndex("note_exports", "user_id", {
    name: "note_exports_one_active_per_user",
    unique: true,
    where: "status IN ('queued', 'running')",
  });

  // The cleanup looks for expired exports and for stuck ones.
  pgm.createIndex("note_exports", "expires_at", {
    where: "expires_at IS NOT NULL",
  });
  pgm.createIndex("note_exports", "updated_at", {
    name: "note_exports_active_updated_at_index",
    where: "status IN ('queued', 'running')",
  });
};

export const down = (pgm) => {
  pgm.dropTable("note_exports");
};
