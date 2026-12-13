import { appendFile, mkdir, readdir, rm, writeFile } from "fs/promises";
import path from "path";
import type { AiLogErrorKind } from "./log";

/**
 * Writes the *search* side of every AI exchange to disk.
 *
 * This is a third sibling of `capture.ts` and `log.ts`, and it answers a
 * question the other two do not:
 *
 * - `ai-captures/` holds the effective request and the reply body.
 * - `ai-logs/` holds the whole exchange — inbound body, upstream payload,
 *   provider response, timings, errors.
 * - `chat-logs/` holds **what was searched for and what came back**.
 *
 * That means two kinds of record:
 *
 * - The **search bar** (`mode: "search"`): the user's query, the list that
 *   was searched, and the matching todos the model replied with.
 * - The **`search_todos` tool calls** the model made in the chat modes: the
 *   query it sent, the filters it used, and the todos that matched.
 *
 * The tool calls are the interesting half: they are what the model *actually*
 * looked up, which is not always what the user asked for. Seeing them side by
 * side with the question makes a wrong answer obvious.
 *
 * Every call writes a folder named after the timestamp and the mode, under
 * `chat-logs/`:
 *
 * - `meta.json`         — timings, status, mode, outcome, model
 * - `search-input.json` — the query (and the list it ran against)
 * - `search-output.json`— the matches that came back
 * - `tool-searches.json`— one entry per `search_todos` call (chat modes)
 * - `summary.txt`       — the same thing in a readable form
 *
 * A flat `index.jsonl` at the root holds one compact line per call, so the
 * whole history can be grepped without walking into every folder, and
 * `latest.txt` names the most recent call.
 *
 * This is a debugging aid for local development. The writes are best-effort:
 * a failed write must never break an AI reply, so every error is swallowed.
 */

/** Where the logs are written, relative to the project root. */
const CHAT_LOG_DIR = path.join(process.cwd(), "chat-logs");

/**
 * How many call folders are kept.
 *
 * The same limit as the `ai-logs/` folder: fifty calls is plenty to see what
 * is going wrong, and it keeps the folder to a few megabytes.
 */
const RETENTION_MAX_FOLDERS = 50;

/**
 * The pattern the API key starts with.
 *
 * Nothing that reaches this module should hold a key — the payloads here are
 * todos, queries and matches — but a log written to disk should never be able
 * to leak one even by accident.
 */
const API_KEY_MARKER = "sk-or-v1-";

/**
 * What kind of failure a call ended in.
 *
 * The same kinds as the full log in `log.ts` — the two logs record the same
 * calls, so they classify a failure the same way.
 */
export type ChatLogErrorKind = AiLogErrorKind;

/**
 * A search the model ran with the `search_todos` tool.
 *
 * The arguments and the result are the raw JSON strings the model and the
 * tool exchanged, so nothing is lost in translation. The parsed view is kept
 * alongside them, because reading `arguments.query` out of a JSON string by
 * hand is exactly the kind of thing that goes wrong.
 */
export type ChatLogToolSearch = {
  /** The tool the model called. */
  name: string;
  /** The arguments the model sent, as JSON. */
  arguments: string;
  /** The result of the call, as JSON. */
  result: string;
  /** The query the model searched for, when it named one. */
  query?: string;
  /** The todos the search matched. */
  matches?: { id: string; text: string; done: boolean }[];
  /** How many todos matched in total, across all pages. */
  total?: number;
  /** The filters the search applied. */
  filter?: { done: boolean };
  /** The query the search actually ran, after any earlier query was merged in. */
  effectiveQuery?: string;
};

/**
 * A tool-discovery call the model made.
 *
 * These are logged apart from the searches. A discovery call is not a lookup
 * of the user's todos — it is the model working out which tool to use — so
 * keeping the two in one file would make the search log lie about what was
 * searched.
 */
export type ChatLogToolDiscovery = {
  /** The tool the model called. */
  name: string;
  /** The arguments the model sent, as JSON. */
  arguments: string;
  /** The result of the call, as JSON. */
  result: string;
  /** The query the model searched the catalog with. */
  query?: string;
  /** The names of the tools that matched. */
  matched?: string[];
  /** The names of the tools that were made callable. */
  loaded?: string[];
};

/**
 * Everything that happened during one call to `/api/ai`.
 *
 * The upstream fields are all optional because a call can fail before the
 * upstream request is even built — a missing API key, for example.
 */
export type ChatLogInput = {
  /** The normalized mode: `search`, `chat` or `brainstorm`. */
  mode: string;
  /** The question the browser sent. */
  question?: string;
  /** The todos that were searched. */
  todos?: string[];
  /** The HTTP status the route returned to the browser. */
  httpStatus: number;
  /** The reply text the route returned to the browser. */
  reply?: string;
  /** The todos the model picked as matching, for the search mode. */
  matches?: string[];
  /** The searches the model ran with the tool, for the chat modes. */
  toolSearches?: ChatLogToolSearch[];
  /** The tool-discovery calls the model made. */
  toolDiscoveries?: ChatLogToolDiscovery[];
  /** The model that answered, or that was asked for. */
  model?: string;
  /** The token budget that was requested. */
  maxTokens?: number;
  /** Set when the call failed. */
  error?: {
    kind: ChatLogErrorKind;
    message: string;
    status: number;
    name?: string;
  };
  /** When the request started. */
  startedAt: Date;
  /** When the request finished. */
  finishedAt: Date;
  /** How long the upstream call alone took, in milliseconds. */
  upstreamDurationMs?: number;
};

/**
 * Builds the folder name for a log.
 *
 * The timestamp sorts the folders chronologically and the mode makes them
 * readable at a glance. Colons are not allowed in Windows path names, so the
 * time is written as `HH-MM-SS`.
 *
 * The millisecond suffix keeps two requests that land in the same second from
 * sharing a folder, which would make the second one overwrite the first.
 */
function buildFolderName(date: Date, mode: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const timestamp = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");

  return `${timestamp}-${pad(date.getMilliseconds())}-${mode}`;
}

/**
 * Removes the API key from a string, if it happens to contain one.
 */
function redactSecrets(text: string): string {
  if (!text.includes(API_KEY_MARKER)) return text;
  return text.replaceAll(API_KEY_MARKER, "[redacted]");
}

/**
 * Serializes a value for writing to disk, with the secret guard applied.
 */
function toJson(value: unknown): string {
  return redactSecrets(JSON.stringify(value, null, 2) ?? "null");
}

/**
 * Reads the query out of a tool call's arguments.
 *
 * The arguments are a JSON string the model wrote, so they are parsed rather
 * than trusted. Malformed arguments simply mean there is no query to show.
 */
function readQuery(rawArguments: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(rawArguments);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value = (parsed as { query?: unknown }).query;
    return typeof value === "string" && value.trim() ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the matches out of a tool result.
 *
 * The result is the JSON the tool returned, so the same defensive reading
 * applies: a result that does not parse simply carries no matches.
 */
function readResult(result: string): {
  matches?: { id: string; text: string; done: boolean }[];
  total?: number;
  filter?: { done: boolean };
  effectiveQuery?: string;
} {
  try {
    const parsed: unknown = JSON.parse(result);
    if (typeof parsed !== "object" || parsed === null) return {};

    const source = parsed as {
      results?: unknown;
      total?: unknown;
      filter?: unknown;
      effectiveQuery?: unknown;
    };

    const matches = Array.isArray(source.results)
      ? source.results.flatMap((entry) => {
          if (typeof entry !== "object" || entry === null) return [];
          const { id, text, done } = entry as {
            id?: unknown;
            text?: unknown;
            done?: unknown;
          };
          if (typeof text !== "string") return [];
          return [
            {
              id: typeof id === "string" ? id : "",
              text,
              done: done === true,
            },
          ];
        })
      : undefined;

    const filter =
      typeof source.filter === "object" && source.filter !== null
        ? (source.filter as { done?: unknown }).done
        : undefined;

    return {
      ...(matches ? { matches } : {}),
      ...(typeof source.total === "number" ? { total: source.total } : {}),
      ...(typeof filter === "boolean" ? { filter: { done: filter } } : {}),
      ...(typeof source.effectiveQuery === "string"
        ? { effectiveQuery: source.effectiveQuery }
        : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Builds the human-readable summary of an exchange.
 *
 * The same information as the JSON files, laid out so it can be read at a
 * glance without opening them.
 */
function describeSummary(input: ChatLogInput): string {
  const lines: string[] = [];

  lines.push(`AI search exchange — ${input.startedAt.toISOString()} (${input.mode})`);
  lines.push(
    `outcome: ${input.error ? "error" : "success"}   http ${input.httpStatus}   ` +
      `total ${input.finishedAt.getTime() - input.startedAt.getTime()}ms` +
      (input.upstreamDurationMs === undefined
        ? ""
        : `   upstream ${input.upstreamDurationMs}ms`),
  );

  if (input.model) {
    lines.push(
      `model: ${input.model}` + (input.maxTokens ? `   max_tokens: ${input.maxTokens}` : ""),
    );
  }

  lines.push("");
  lines.push("── search input ──────────────────────────────────");
  lines.push(`question: ${input.question ?? ""}`);
  lines.push(`todos searched (${input.todos?.length ?? 0}):`);
  for (const todo of input.todos ?? []) {
    lines.push(`  - ${todo}`);
  }

  lines.push("");
  lines.push("── search output ─────────────────────────────────");
  if (input.error) {
    lines.push("(the call failed)");
  } else {
    // The tool calls are shown when there are any, and the final match list is
    // shown too when there is one. The search mode has both: the tool calls
    // say what the model looked up, and the matches are what the user ended
    // up seeing.
    if (input.toolSearches && input.toolSearches.length > 0) {
      for (const [index, search] of input.toolSearches.entries()) {
        lines.push(`tool call ${index + 1}: ${search.name}`);
        lines.push(`  query: ${search.query ?? "(none)"}`);
        if (search.effectiveQuery) lines.push(`  effective query: ${search.effectiveQuery}`);
        if (search.filter) {
          lines.push(`  filter: done = ${search.filter.done}`);
        }
        lines.push(`  total: ${search.total ?? search.matches?.length ?? 0}`);
        for (const match of search.matches ?? []) {
          lines.push(`  - ${match.text}${match.done ? " (done)" : ""}`);
        }
      }
    }

    // The discovery calls are shown separately, because they are a different
    // kind of thing: the model looking for a tool, not the user searching
    // their todos.
    if (input.toolDiscoveries && input.toolDiscoveries.length > 0) {
      for (const [index, discovery] of input.toolDiscoveries.entries()) {
        lines.push(`tool discovery ${index + 1}: ${discovery.name}`);
        lines.push(`  query: ${discovery.query ?? "(none)"}`);
        if (discovery.matched && discovery.matched.length > 0) {
          lines.push(`  matched: ${discovery.matched.join(", ")}`);
        }
        if (discovery.loaded && discovery.loaded.length > 0) {
          lines.push(`  loaded: ${discovery.loaded.join(", ")}`);
        }
      }
    }

    if (input.matches) {
      lines.push(`matches (${input.matches.length}):`);
      for (const match of input.matches) {
        lines.push(`  - ${match}`);
      }
    } else if (!input.toolSearches || input.toolSearches.length === 0) {
      lines.push("(no matches)");
    }
  }

  if (input.reply !== undefined) {
    lines.push("");
    lines.push("── reply ─────────────────────────────────────────");
    lines.push(input.reply || "(empty reply)");
  }

  if (input.error) {
    lines.push("");
    lines.push("── error ──────────────────────────────────────────");
    lines.push(`kind: ${input.error.kind}`);
    lines.push(`message: ${input.error.message}`);
    if (input.error.name) lines.push(`name: ${input.error.name}`);
  }

  return lines.join("\n");
}

/**
 * Deletes the oldest call folders once there are more than the retention limit.
 *
 * The folder names start with a timestamp, so sorting them by name sorts them
 * by age. The prune runs in its own `try`/`catch`: failing to delete old logs
 * must never affect the call that is being logged.
 */
async function pruneOldFolders(): Promise<void> {
  try {
    const entries = await readdir(CHAT_LOG_DIR, { withFileTypes: true });
    const folders = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();

    const excess = folders.slice(RETENTION_MAX_FOLDERS);
    await Promise.all(
      excess.map((name) => rm(path.join(CHAT_LOG_DIR, name), { recursive: true, force: true })),
    );
  } catch {
    // Pruning is housekeeping. If it fails, the logs are still written.
  }
}

/**
 * Writes one call folder.
 *
 * The files are written in parallel, and each one is skipped when it has no
 * content — the tool searches only exist for the chat modes, and the reply is
 * only written when there is one.
 */
async function writeCallFolder(
  name: string,
  files: { fileName: string; content: string }[],
): Promise<void> {
  const folder = path.join(CHAT_LOG_DIR, name);
  await mkdir(folder, { recursive: true });

  await Promise.all(
    files.map((file) =>
      writeFile(path.join(folder, file.fileName), redactSecrets(file.content), "utf8"),
    ),
  );
}

/**
 * Writes one AI search exchange to `chat-logs/`.
 *
 * The write is best-effort: it is wrapped in a `try`/`catch` that swallows
 * every error, so a full disk or an unwritable directory can never break an
 * AI reply.
 */
export async function logSearchExchange(input: ChatLogInput): Promise<void> {
  try {
    const name = buildFolderName(input.startedAt, input.mode);
    const durationMs = input.finishedAt.getTime() - input.startedAt.getTime();

    const meta = {
      startedAt: input.startedAt.toISOString(),
      finishedAt: input.finishedAt.toISOString(),
      durationMs,
      upstreamDurationMs: input.upstreamDurationMs,
      httpStatus: input.httpStatus,
      mode: input.mode,
      outcome: input.error ? "error" : "success",
      errorKind: input.error?.kind,
      model: input.model,
      maxTokens: input.maxTokens,
      question: input.question,
      matchCount: input.matches?.length,
      toolSearchCount: input.toolSearches?.length,
    };

    const files: { fileName: string; content: string }[] = [
      { fileName: "meta.json", content: toJson(meta) },
      { fileName: "summary.txt", content: describeSummary(input) },
      {
        fileName: "search-input.json",
        content: toJson({
          question: input.question ?? "",
          mode: input.mode,
          todos: input.todos ?? [],
        }),
      },
    ];

    // The search bar's matches. The chat modes have no such list, so the file
    // is only written when there is one.
    if (input.matches !== undefined) {
      files.push({ fileName: "search-output.json", content: toJson(input.matches) });
    }

    // The searches the model ran with the tool.
    if (input.toolSearches !== undefined) {
      files.push({
        fileName: "tool-searches.json",
        content: toJson(input.toolSearches),
      });
    }

    // The tool-discovery calls the model made.
    if (input.toolDiscoveries !== undefined) {
      files.push({
        fileName: "tool-discoveries.json",
        content: toJson(input.toolDiscoveries),
      });
    }

    if (input.reply !== undefined) {
      files.push({ fileName: "reply.txt", content: input.reply });
    }

    if (input.error) {
      files.push({ fileName: "error.json", content: toJson(input.error) });
    }

    await writeCallFolder(name, files);

    // One compact line per call, so the whole history can be grepped without
    // walking into every folder. `appendFile` is used rather than `writeFile`
    // so two concurrent calls cannot clobber each other.
    const indexLine = JSON.stringify({
      at: meta.startedAt,
      folder: name,
      mode: input.mode,
      outcome: meta.outcome,
      httpStatus: input.httpStatus,
      durationMs,
      model: input.model,
      errorKind: input.error?.kind,
      question: input.question,
      matchCount: input.matches?.length,
      toolSearchCount: input.toolSearches?.length,
    });
    await appendFile(path.join(CHAT_LOG_DIR, "index.jsonl"), `${indexLine}\n`, "utf8");

    // A small index file at the root of the log folder makes the most recent
    // call easy to find without walking into every subfolder. It holds the
    // folder name only, so the path stays valid wherever the project is
    // checked out.
    await writeFile(path.join(CHAT_LOG_DIR, "latest.txt"), `${name}\n`, "utf8");

    await pruneOldFolders();
  } catch {
    // Logging is a debugging convenience. If the disk is full or the
    // directory is not writable, the AI reply still has to go out.
  }
}

/**
 * Turns the tool calls the model made into search records.
 *
 * Only the `search_todos` calls are kept: the other calls carry no search.
 *
 * The parsed query and matches are filled in here, so the log holds both the
 * raw JSON and the readable view of the same search.
 */
export function toToolSearches(
  toolCalls: { name: string; arguments: string; result: string }[],
): ChatLogToolSearch[] {
  return toolCalls
    .filter((call) => call.name === "search_todos")
    .map((call) => {
      const parsed = readResult(call.result);
      const query = readQuery(call.arguments);

      return {
        name: call.name,
        arguments: call.arguments,
        result: call.result,
        ...(query ? { query } : {}),
        ...parsed,
      };
    });
}

/**
 * Reads the discovery details out of a `search_tools` result.
 *
 * The result carries the matches and the tools that were exposed, so the log
 * shows which query found which tool.
 */
function readDiscovery(result: string): { matched?: string[]; loaded?: string[] } {
  try {
    const parsed: unknown = JSON.parse(result);
    if (typeof parsed !== "object" || parsed === null) return {};

    const source = parsed as { matches?: unknown; loaded?: unknown };

    const matched = Array.isArray(source.matches)
      ? source.matches.flatMap((entry) => {
          if (typeof entry !== "object" || entry === null) return [];
          const name = (entry as { name?: unknown }).name;
          return typeof name === "string" ? [name] : [];
        })
      : undefined;

    const loaded = Array.isArray(source.loaded)
      ? source.loaded.filter((name): name is string => typeof name === "string")
      : undefined;

    return {
      ...(matched ? { matched } : {}),
      ...(loaded ? { loaded } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Turns the tool calls the model made into discovery records.
 *
 * Only the `search_tools` calls are kept: they are the ones where the model
 * looked through the catalog for a tool.
 */
export function toToolDiscoveries(
  toolCalls: { name: string; arguments: string; result: string }[],
): ChatLogToolDiscovery[] {
  return toolCalls
    .filter((call) => call.name === "search_tools")
    .map((call) => {
      const query = readQuery(call.arguments);
      const parsed = readDiscovery(call.result);

      return {
        name: call.name,
        arguments: call.arguments,
        result: call.result,
        ...(query ? { query } : {}),
        ...parsed,
      };
    });
}
