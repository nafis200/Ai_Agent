import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The shared todo store, seen from the app.
 *
 * The file lives at `mcp-server/todos.json` and is shared with the MCP
 * server, which reads it on every search. The app is the only writer.
 *
 * This is a TypeScript copy of `mcp-server/store.mjs` rather than an import
 * of it: TypeScript cannot type an untyped `.mjs` module without a
 * declaration file, and enabling `allowJs` would pull the whole `.mjs`
 * folder into the type check. The two files hold the same logic — the path,
 * the seeding and the atomic write — and must be kept in step.
 */

export type StoredTodo = {
  id: string;
  text: string;
  done: boolean;
  /** ISO timestamp, when the todo carries one. The date filters need it. */
  createdAt?: string;
};

const STORE_PATH = join(process.cwd(), "mcp-server", "todos.json");
const SEED_PATH = join(process.cwd(), "public", "data.json");

/**
 * The largest list the store accepts.
 *
 * The browser is an untrusted client of this route — anyone who can reach the
 * app can send a request to it — so the list is bounded rather than trusted.
 */
const MAX_TODOS = 2000;

/** The longest a single todo's text may be. */
const MAX_TEXT_LENGTH = 2000;

/**
 * Reads the current list.
 *
 * The file is read on every call rather than cached, so the app always sees
 * what was just written.
 *
 * A missing or corrupt file yields an empty list instead of throwing. The
 * store is a convenience, not a database — losing it must not break the page.
 */
export function getTodos(): StoredTodo[] {
  if (!existsSync(STORE_PATH)) return [];

  try {
    const parsed: unknown = JSON.parse(readFileSync(STORE_PATH, "utf8"));
    return Array.isArray(parsed) ? (parsed as StoredTodo[]) : [];
  } catch {
    return [];
  }
}

/**
 * Writes the list atomically.
 *
 * The write goes to a temp file first and is then renamed over the target. A
 * rename within one directory is atomic on POSIX, so a reader — the MCP
 * server, for one — never sees a half-written file: it sees either the old
 * file or the new one.
 *
 * The temp file is created in the same directory as the target, so the rename
 * cannot fail with EXDEV (a cross-device rename).
 */
export function setTodos(todos: StoredTodo[]): void {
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
 * Creates the store from the seed list when it does not exist yet.
 *
 * The seed list carries no creation dates, so each todo is stamped with the
 * moment it was seeded. The date filters need one, and a todo without a date
 * would be excluded by every date filter.
 *
 * The seed only runs when the file is absent — an existing store is never
 * overwritten, so editing `public/data.json` later does not clobber the list.
 */
export function initStore(): void {
  if (existsSync(STORE_PATH)) return;

  let seed: unknown[] = [];
  if (existsSync(SEED_PATH)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(SEED_PATH, "utf8"));
      if (Array.isArray(parsed)) seed = parsed;
    } catch {
      seed = [];
    }
  }

  const loadedAt = new Date().toISOString();

  setTodos(
    seed
      .filter(
        (todo): todo is { id: string; text: string; done?: boolean; createdAt?: string } =>
          typeof todo === "object" &&
          todo !== null &&
          typeof (todo as { id?: unknown }).id === "string" &&
          typeof (todo as { text?: unknown }).text === "string",
      )
      .map((todo) => ({
        id: todo.id,
        text: todo.text,
        done: todo.done === true,
        createdAt: todo.createdAt ?? loadedAt,
      })),
  );
}

/**
 * Validates a list that came from the browser.
 *
 * Returns `null` when the payload is not a list of todos, so the caller can
 * reject it. Every field is checked: the file is written by an untrusted
 * client, and a malformed entry would break the search engine later.
 */
export function validateTodos(payload: unknown): StoredTodo[] | null {
  if (typeof payload !== "object" || payload === null) return null;

  const list = (payload as { todos?: unknown }).todos;
  if (!Array.isArray(list)) return null;
  if (list.length > MAX_TODOS) return null;

  const todos: StoredTodo[] = [];

  for (const item of list) {
    if (typeof item !== "object" || item === null) return null;

    const todo = item as Partial<StoredTodo>;

    if (typeof todo.id !== "string" || !todo.id) return null;
    if (typeof todo.text !== "string") return null;
    if (todo.text.length > MAX_TEXT_LENGTH) return null;
    if (typeof todo.done !== "boolean") return null;

    if (todo.createdAt !== undefined) {
      if (typeof todo.createdAt !== "string") return null;
      if (Number.isNaN(Date.parse(todo.createdAt))) return null;
    }

    todos.push({
      id: todo.id,
      text: todo.text,
      done: todo.done,
      ...(todo.createdAt ? { createdAt: todo.createdAt } : {}),
    });
  }

  return todos;
}
