#!/usr/bin/env node
// The shared todo store.
//
// One JSON file that both the browser app and the MCP server read and write.
// The file is the source of truth; the app keeps a React copy in memory and
// syncs it here.
//
// The app has its own copy of this logic in `lib/todo-store.ts`. TypeScript
// cannot import an untyped `.mjs` module without a declaration file, and
// enabling `allowJs` would pull this whole folder into the type check, so the
// app-side copy is written out separately. The two hold the same path, the
// same seeding and the same atomic write — keep them in step.

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = process.cwd();
const STORE_PATH = join(ROOT, "mcp-server", "todos.json");
const SEED_PATH = join(ROOT, "public", "data.json");

/**
 * Whether a value is a todo the search engine can work with.
 *
 * The store is written by the browser, which is an untrusted client, so the
 * entries are checked before the engine sees them. A malformed entry would
 * otherwise crash the search on `todo.text`.
 */
function isTodo(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof value.id === "string" &&
    typeof value.text === "string" &&
    typeof value.done === "boolean"
  );
}

/**
 * Reads the store.
 *
 * The file is read on every call rather than cached, so a todo added in the
 * browser shows up on the very next search.
 *
 * A missing or corrupt file yields an empty list instead of throwing. The
 * store is a convenience, not a database — losing it must not take the server
 * down, and the browser rewrites it on the next change anyway.
 */
export function readTodos() {
  if (!existsSync(STORE_PATH)) return [];

  try {
    const parsed = JSON.parse(readFileSync(STORE_PATH, "utf8"));
    return Array.isArray(parsed) ? parsed.filter(isTodo) : [];
  } catch {
    return [];
  }
}

/**
 * Writes the store atomically.
 *
 * The write goes to a temp file first and is then renamed over the target. A
 * rename within one directory is atomic on POSIX, so a reader never sees a
 * half-written file: it sees either the old file or the new one.
 *
 * The temp file is created in the same directory as the target, so the rename
 * cannot fail with EXDEV (a cross-device rename).
 */
export function writeTodos(todos) {
  mkdirSync(dirname(STORE_PATH), { recursive: true });

  const tmp = `${STORE_PATH}.${process.pid}.tmp`;

  try {
    writeFileSync(tmp, `${JSON.stringify(todos, null, 2)}\n`, "utf8");
    renameSync(tmp, STORE_PATH);
  } catch (error) {
    // The temp file holds a full copy of the list, so it is removed when the
    // rename fails rather than left behind on disk.
    try {
      unlinkSync(tmp);
    } catch {
      // It was never created, or it is already gone.
    }

    throw error;
  }
}

/**
 * Creates the store from the seed list the first time it is used.
 *
 * The seed list carries no creation dates, so each todo is stamped with the
 * moment it was seeded. The date filters need one, and a todo without a date
 * would be excluded by every date filter.
 *
 * The seed only runs when the file is absent — an existing store is never
 * overwritten, so editing `public/data.json` later does not clobber the list.
 * Delete `mcp-server/todos.json` to re-seed it.
 */
export function ensureStore() {
  if (existsSync(STORE_PATH)) return;

  let seed = [];
  if (existsSync(SEED_PATH)) {
    try {
      const parsed = JSON.parse(readFileSync(SEED_PATH, "utf8"));
      if (Array.isArray(parsed)) seed = parsed;
    } catch {
      seed = [];
    }
  }

  const loadedAt = new Date().toISOString();
  writeTodos(
    seed
      .filter(
        (todo) =>
          todo &&
          typeof todo === "object" &&
          typeof todo.id === "string" &&
          typeof todo.text === "string",
      )
      .map((todo) => ({
        id: todo.id,
        text: todo.text,
        done: todo.done === true,
        createdAt: todo.createdAt ?? loadedAt,
      })),
  );
}

export { STORE_PATH };
