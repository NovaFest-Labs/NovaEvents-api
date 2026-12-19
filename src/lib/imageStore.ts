import fs from "fs";
import path from "path";
import { getDb } from "./db";

/**
 * Stores event cover image URLs in SQLite so separate API instances sharing
 * the same index database don't overwrite each other's updates.
 */

// Resolved lazily (not at module load) so tests can point it at a temp
// legacy file via IMAGE_STORE_PATH after this module has already been imported.
function storePath(): string {
  return (
    process.env.IMAGE_STORE_PATH ??
    path.join(process.cwd(), "data", "event-images.json")
  );
}

let importedLegacyPath: string | null = null;

function importLegacyStore(): void {
  const target = storePath();
  if (importedLegacyPath === target) return;

  if (fs.existsSync(target)) {
    const parsed: unknown = JSON.parse(fs.readFileSync(target, "utf-8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Invalid legacy image store at "${target}"`);
    }

    const entries = Object.entries(parsed);
    if (
      entries.some(
        ([eventId, url]) => !/^\d+$/.test(eventId) || typeof url !== "string"
      )
    ) {
      throw new Error(`Invalid entry in legacy image store at "${target}"`);
    }

    const db = getDb();
    const insert = db.prepare(
      "INSERT OR IGNORE INTO event_images (event_id, image_url) VALUES (?, ?)"
    );
    db.transaction(() => {
      for (const [eventId, url] of entries) {
        insert.run(Number(eventId), url);
      }
    })();
  }

  importedLegacyPath = target;
}

/** Stores (or replaces) the cover image URL for an event. */
export function setEventImageUrl(eventId: number, url: string): void {
  importLegacyStore();
  getDb()
    .prepare(
      `INSERT INTO event_images (event_id, image_url) VALUES (?, ?)
       ON CONFLICT(event_id) DO UPDATE SET image_url=excluded.image_url`
    )
    .run(eventId, url);
}

/** Returns the cover image URL for an event, or undefined if none was uploaded. */
export function getEventImageUrl(eventId: number): string | undefined {
  importLegacyStore();
  const row = getDb()
    .prepare<[number]>("SELECT image_url FROM event_images WHERE event_id = ?")
    .get(eventId) as { image_url: string } | undefined;
  return row?.image_url;
}

/** Test-only: allows the legacy store to be re-imported. */
export function _resetImageStoreCache(): void {
  importedLegacyPath = null;
}
