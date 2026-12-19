import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import Database from "better-sqlite3";

const TEST_STORE_PATH = path.join(os.tmpdir(), `image-store-test-${process.pid}.json`);
const TEST_DB_PATH = path.join(os.tmpdir(), `image-store-test-${process.pid}.db`);
process.env.IMAGE_STORE_PATH = TEST_STORE_PATH;
process.env.INDEX_DB_PATH = TEST_DB_PATH;

import {
  setEventImageUrl,
  getEventImageUrl,
  _resetImageStoreCache,
} from "./imageStore";
import { _resetDbForTests } from "./db";

describe("imageStore", () => {
  beforeEach(() => {
    _resetDbForTests();
    _resetImageStoreCache();
    fs.rmSync(TEST_STORE_PATH, { force: true });
    fs.rmSync(TEST_DB_PATH, { force: true });
  });

  afterEach(() => {
    _resetDbForTests();
    fs.rmSync(TEST_STORE_PATH, { force: true });
    fs.rmSync(TEST_DB_PATH, { force: true });
  });

  it("returns undefined for an event with no stored image", () => {
    expect(getEventImageUrl(1)).toBeUndefined();
  });

  it("returns the URL after it has been set", () => {
    setEventImageUrl(1, "https://cdn.example/a.png");

    expect(getEventImageUrl(1)).toBe("https://cdn.example/a.png");
  });

  it("replaces the URL on re-upload", () => {
    setEventImageUrl(1, "https://cdn.example/a.png");
    setEventImageUrl(1, "https://cdn.example/b.png");

    expect(getEventImageUrl(1)).toBe("https://cdn.example/b.png");
  });

  it("keeps entries for different events independent", () => {
    setEventImageUrl(1, "https://cdn.example/a.png");
    setEventImageUrl(2, "https://cdn.example/b.png");

    expect(getEventImageUrl(1)).toBe("https://cdn.example/a.png");
    expect(getEventImageUrl(2)).toBe("https://cdn.example/b.png");
  });

  it("persists across a database connection reset", () => {
    setEventImageUrl(1, "https://cdn.example/a.png");
    _resetDbForTests();
    _resetImageStoreCache();

    expect(getEventImageUrl(1)).toBe("https://cdn.example/a.png");
  });

  it("preserves updates made through separate SQLite connections", () => {
    setEventImageUrl(1, "https://cdn.example/a.png");

    const secondInstance = new Database(TEST_DB_PATH);
    secondInstance
      .prepare("INSERT INTO event_images (event_id, image_url) VALUES (?, ?)")
      .run(2, "https://cdn.example/b.png");
    secondInstance.close();

    _resetDbForTests();
    _resetImageStoreCache();
    expect(getEventImageUrl(1)).toBe("https://cdn.example/a.png");
    expect(getEventImageUrl(2)).toBe("https://cdn.example/b.png");
  });

  it("imports URLs from the legacy JSON store without replacing database values", () => {
    fs.writeFileSync(
      TEST_STORE_PATH,
      JSON.stringify({ "1": "https://cdn.example/legacy.png" })
    );
    expect(getEventImageUrl(1)).toBe("https://cdn.example/legacy.png");
    setEventImageUrl(1, "https://cdn.example/current.png");
    _resetImageStoreCache();

    expect(getEventImageUrl(1)).toBe("https://cdn.example/current.png");
  });
});
