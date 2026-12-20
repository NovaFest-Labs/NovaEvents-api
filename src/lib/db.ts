import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import config from "./config";

// Resolved lazily (not at module load) so tests can point it at a temp
// path via INDEX_DB_PATH before the connection is first opened.
// config.indexDbPath is a getter, so the env var is still read at call time.
function dbPath(): string {
  return config.indexDbPath;
}

let db: Database.Database | null = null;

function openDb(): Database.Database {
  const target = dbPath();
  const dir = path.dirname(target);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new Error(
      `Failed to create the index database directory at "${dir}": ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  const instance = new Database(target);

  // Simple key-value table storing a JSON payload per event id and an updated timestamp.
  // organizer and status columns are indexed for efficient SQL filtering (issue #91).
  instance.exec(`
    CREATE TABLE IF NOT EXISTS events_index (
      id INTEGER PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      organizer TEXT,
      status TEXT
    );
  `);

  // Migration: add organizer and status columns to existing databases that
  // were created before these columns were introduced.
  const existing = instance
    .prepare("PRAGMA table_info(events_index)")
    .all() as Array<{ name: string }>;
  const columnNames = new Set(existing.map((c) => c.name));
  if (!columnNames.has("organizer")) {
    instance.exec("ALTER TABLE events_index ADD COLUMN organizer TEXT");
  }
  if (!columnNames.has("status")) {
    instance.exec("ALTER TABLE events_index ADD COLUMN status TEXT");
  }

  // Indexes for the organizer and status filter columns
  instance.exec(`
    CREATE INDEX IF NOT EXISTS idx_events_index_organizer ON events_index (organizer);
    CREATE INDEX IF NOT EXISTS idx_events_index_status ON events_index (status);
  `);

  // #98: idempotency-key store for the ticket-purchase notify endpoint.
  // A key is scoped to a (ticket_id, event_id) pair and retained for 24 h.
  // response_body is the JSON string returned on the first successful request.
  instance.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      idempotency_key TEXT NOT NULL,
      event_id INTEGER NOT NULL,
      ticket_id INTEGER NOT NULL,
      response_body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (idempotency_key, event_id, ticket_id)
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created_at
      ON idempotency_keys (created_at);
  `);

  instance.exec(`
    CREATE TABLE IF NOT EXISTS event_images (
      event_id INTEGER PRIMARY KEY,
      image_url TEXT NOT NULL
    );
  `);

  const idempotencyColumns = instance
    .prepare("PRAGMA table_info(idempotency_keys)")
    .all() as Array<{ name: string }>;
  if (!idempotencyColumns.some((c) => c.name === "status")) {
    instance.exec("ALTER TABLE idempotency_keys ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'");
  }

  // #131: signed challenges are single-use. Entries are pruned after the
  // signature freshness window so a spent challenge can't live forever.
  instance.exec(`
    CREATE TABLE IF NOT EXISTS consumed_challenges (
      address TEXT NOT NULL,
      message TEXT NOT NULL,
      consumed_at INTEGER NOT NULL,
      PRIMARY KEY (address, message)
    );
    CREATE INDEX IF NOT EXISTS idx_consumed_challenges_consumed_at
      ON consumed_challenges (consumed_at);
  `);

  return instance;
}

/** Returns the shared database connection, opening it on first use. */
export function getDb(): Database.Database {
  if (!db) db = openDb();
  return db;
}

/** Test-only: clears the cached connection so the next getDb() reopens it. */
export function _resetDbForTests(): void {
  db?.close();
  db = null;
}
