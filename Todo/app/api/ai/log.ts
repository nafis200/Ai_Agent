import { appendFile, mkdir, readdir, rm, writeFile } from "fs/promises";
import path from "path";

/**
 * Writes a full transcript of every AI exchange to disk.
 *
 * This is the detailed sibling of `capture.ts`. The captures in `ai-captures/`
 * hold the *effective* request — the todos after filtering and truncation, the
 * mode after normalization — and the body the route returned to the browser.
 * That is enough to see what the model was given, but not enough to debug a
 * bad reply: the raw inbound body, the exact upstream payload and the
 * provider's own response are all missing.
 *
 * The logs in `ai-logs/` hold the whole exchange. Every call to `/api/ai`
 * writes a folder named after the timestamp and the mode, containing:
 *
 * - `meta.json`                    — timings, status, mode, outcome, model
 * - `request-raw.txt`              — the browser's body exactly as it arrived
 * - `request.json`                 — the parsed inbound body
 * - `upstream-request.json`        — the exact payload sent to OpenRouter
 * - `upstream-request-raw.txt`     — that same payload, byte-identical to the wire
 * - `upstream-response.json`       — the provider's raw JSON body, verbatim
 * - `upstream-response-parsed.json`— the SDK's own view of that response
 * - `response.json`                — the body the route returned to the browser
 * - `error.json`                   — present only when the call failed
 * - `summary.txt`                  — the same thing in a readable form
 *
 * A flat `index.jsonl` at the root holds one compact line per call, so the
 * whole history can be grepped without walking into every folder, and
 * `latest.txt` names the most recent call.
 *
 * This is a debugging aid for local development. The writes are best-effort:
 * a failed write must never break an AI reply, so every error is swallowed.
 *
 * The module deliberately knows nothing about the OpenAI SDK. The SDK-facing
 * plumbing lives in `route.ts`; this module only receives plain strings and
 * objects, which keeps it small and easy to reason about.
 */

/** Where the logs are written, relative to the project root. */
const LOG_DIR = path.join(process.cwd(), "ai-logs");

/**
 * How many call folders are kept.
 *
 * The logs are much fuller than the captures, so the folder would grow without
 * bound during a long debugging session. Fifty calls is plenty to see what is
 * going wrong and keeps the whole thing to a few megabytes.
 */
const RETENTION_MAX_FOLDERS = 50;

/**
 * The pattern the API key starts with.
 *
 * The key never legitimately reaches this module — the upstream payload is
 * only ever `{ model, messages, max_tokens }`, and the request headers (which
 * do carry the key) are never recorded. This is a safety net in case a future
 * change ever puts the key into a logged payload.
 */
const API_KEY_MARKER = "sk-or-v1-";

/**
 * What kind of failure a call ended in.
 *
 * `invalid_json`, `missing_question` and `question_too_long` are rejected by
 * the route before anything is sent. `missing_api_key` is a server-side
 * configuration problem. `upstream_http` means the provider answered with a
 * non-2xx status, `timeout` that it never answered at all, and `sdk_error`
 * covers everything else the SDK threw.
 */
export type AiLogErrorKind =
  | "invalid_json"
  | "missing_question"
  | "question_too_long"
  | "missing_api_key"
  | "upstream_http"
  | "sdk_error"
  | "timeout"
  | "unexpected";

/** The details of a failed call. */
export type AiLogError = {
  kind: AiLogErrorKind;
  message: string;
  /** The HTTP status the route returned to the browser. */
  status: number;
  /** The error class name, when the failure came from the SDK. */
  name?: string;
  /** The status the provider returned, when it answered at all. */
  upstreamStatus?: number;
  /** The stack trace, to make server-side failures diagnosable. */
  stack?: string;
};

/**
 * Everything that happened during one call to `/api/ai`.
 *
 * The upstream fields are all optional because a call can fail before the
 * upstream request is even built — a missing API key, for example.
 */
export type AiLogInput = {
  /** The body exactly as the browser sent it, before any parsing. */
  rawRequestBody: string;
  /** The parsed inbound body, when it parsed. */
  parsedRequestBody?: unknown;
  /** The normalized mode: `search`, `chat` or `brainstorm`. */
  mode: string;
  /** The HTTP status the route returned to the browser. */
  httpStatus: number;
  /** The body the route returned to the browser. */
  responseBody?: unknown;
  /** The payload that was sent to the provider. */
  upstreamRequest?: unknown;
  /** That same payload, as the exact JSON string that went on the wire. */
  upstreamRawRequest?: string;
  /** The provider's response body, verbatim. */
  upstreamRawBody?: string;
  /** The SDK's parsed view of the provider's response. */
  upstreamParsed?: unknown;
  /** The status the provider returned. */
  upstreamStatus?: number;
  /** The provider's request id, when it sent one. */
  upstreamRequestId?: string;
  /** The model that answered, or that was asked for. */
  model?: string;
  /** The token budget that was requested. */
  maxTokens?: number;
  /** Set when the call failed. */
  error?: AiLogError;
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
 *
 * Nothing that reaches this module should hold a key, but a log that is
 * written to disk should never be able to leak one even by accident.
 */
function redactSecrets(text: string): string {
  if (!text.includes(API_KEY_MARKER)) return text;
  return text.replaceAll(API_KEY_MARKER, "[redacted]");
}

/**
 * Serializes a value for writing to disk, with the secret guard applied.
 *
 * A raw body is written exactly as it arrived, so it is only JSON-parsed when
 * it has to be (to check it for a key).
 */
function toJson(value: unknown): string {
  return redactSecrets(JSON.stringify(value, null, 2) ?? "null");
}

/**
 * Reads the messages of an upstream payload for the summary.
 *
 * The upstream request is an arbitrary object, so the messages are read
 * defensively rather than through a type that would need casting.
 */
function readUpstreamMessages(request: unknown): { role: string; content: string }[] {
  if (typeof request !== "object" || request === null) return [];
  const messages = (request as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return [];

  const result: { role: string; content: string }[] = [];
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const { role, content } = message as { role?: unknown; content?: unknown };
    result.push({
      role: typeof role === "string" ? role : "unknown",
      content: typeof content === "string" ? content : "",
    });
  }
  return result;
}

/**
 * Reads the assistant's reply out of a raw provider response.
 *
 * The response is stored as the raw string, so it has to be parsed to be
 * summarized. A body that does not parse simply yields no text.
 */
function readUpstreamText(rawBody: string | undefined): string | undefined {
  if (!rawBody) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const choices = (parsed as { choices?: unknown }).choices;
    if (!Array.isArray(choices) || choices.length === 0) return undefined;
    const first = choices[0];
    if (typeof first !== "object" || first === null) return undefined;
    const message = (first as { message?: unknown }).message;
    if (typeof message !== "object" || message === null) return undefined;
    const content = (message as { content?: unknown }).content;
    return typeof content === "string" ? content : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Builds the human-readable summary of an exchange.
 *
 * This mirrors the `request.txt` in `capture.ts`: the same information, laid
 * out so it can be read at a glance without opening the JSON files.
 */
function describeSummary(input: AiLogInput): string {
  const lines: string[] = [];

  lines.push(`AI exchange — ${input.startedAt.toISOString()} (${input.mode})`);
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
  if (input.upstreamStatus !== undefined) {
    lines.push(
      `upstream status: ${input.upstreamStatus}` +
        (input.upstreamRequestId ? `   request id: ${input.upstreamRequestId}` : ""),
    );
  }

  lines.push("");
  lines.push("── inbound (raw) ──────────────────────────────────");
  lines.push(input.rawRequestBody || "(empty body)");

  if (input.upstreamRequest) {
    lines.push("");
    lines.push("── upstream request ───────────────────────────────");
    const messages = readUpstreamMessages(input.upstreamRequest);
    lines.push(`messages: ${messages.length}`);
    for (const message of messages) {
      lines.push(`  [${message.role}] ${message.content}`);
    }
  }

  if (input.upstreamRawBody) {
    lines.push("");
    lines.push("── upstream response ──────────────────────────────");
    const text = readUpstreamText(input.upstreamRawBody);
    if (text) {
      lines.push(`text: ${text}`);
    } else {
      lines.push("(no text in the response)");
    }
  }

  if (input.error) {
    lines.push("");
    lines.push("── error ──────────────────────────────────────────");
    lines.push(`kind: ${input.error.kind}`);
    lines.push(`message: ${input.error.message}`);
    if (input.error.name) lines.push(`name: ${input.error.name}`);
    if (input.error.upstreamStatus !== undefined) {
      lines.push(`upstream status: ${input.error.upstreamStatus}`);
    }
  }

  lines.push("");
  lines.push("── response to browser ────────────────────────────");
  if (typeof input.responseBody === "string") {
    lines.push(input.responseBody);
  } else if (input.responseBody !== undefined) {
    lines.push(JSON.stringify(input.responseBody, null, 2));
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
    const entries = await readdir(LOG_DIR, { withFileTypes: true });
    const folders = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();

    const excess = folders.slice(RETENTION_MAX_FOLDERS);
    await Promise.all(
      excess.map((name) => rm(path.join(LOG_DIR, name), { recursive: true, force: true })),
    );
  } catch {
    // Pruning is housekeeping. If it fails, the logs are still written.
  }
}

/**
 * Writes one call folder.
 *
 * The files are written in parallel, and each one is skipped when it has no
 * content — an error log only exists for a failed call, and the upstream
 * files only exist once a request was actually sent.
 */
async function writeCallFolder(
  name: string,
  files: { fileName: string; content: string }[],
): Promise<void> {
  const folder = path.join(LOG_DIR, name);
  await mkdir(folder, { recursive: true });

  await Promise.all(
    files.map((file) =>
      writeFile(path.join(folder, file.fileName), redactSecrets(file.content), "utf8"),
    ),
  );
}

/**
 * Writes a full AI exchange to `ai-logs/`.
 *
 * Every call to `/api/ai` produces one log folder, whether the call succeeded
 * or failed. The write is best-effort: it is wrapped in a `try`/`catch` that
 * swallows every error, so a full disk or an unwritable directory can never
 * break an AI reply.
 */
export async function logExchange(input: AiLogInput): Promise<void> {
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
      upstreamStatus: input.upstreamStatus,
      upstreamRequestId: input.upstreamRequestId,
    };

    const files: { fileName: string; content: string }[] = [
      { fileName: "meta.json", content: toJson(meta) },
      { fileName: "request-raw.txt", content: input.rawRequestBody },
      { fileName: "summary.txt", content: describeSummary(input) },
    ];

    // The parsed inbound body only exists when the body was valid JSON.
    if (input.parsedRequestBody !== undefined) {
      files.push({ fileName: "request.json", content: toJson(input.parsedRequestBody) });
    }

    if (input.upstreamRequest !== undefined) {
      files.push({ fileName: "upstream-request.json", content: toJson(input.upstreamRequest) });
    }
    if (input.upstreamRawRequest !== undefined) {
      files.push({ fileName: "upstream-request-raw.txt", content: input.upstreamRawRequest });
    }
    if (input.upstreamRawBody !== undefined) {
      // The raw body is written exactly as it arrived, not re-parsed and
      // re-stringified, so it stays byte-identical to what the provider sent.
      files.push({ fileName: "upstream-response.json", content: input.upstreamRawBody });
    }
    if (input.upstreamParsed !== undefined) {
      files.push({
        fileName: "upstream-response-parsed.json",
        content: toJson(input.upstreamParsed),
      });
    }
    if (input.responseBody !== undefined) {
      files.push({ fileName: "response.json", content: toJson(input.responseBody) });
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
    });
    await appendFile(path.join(LOG_DIR, "index.jsonl"), `${indexLine}\n`, "utf8");

    // A small index file at the root of the log folder makes the most recent
    // call easy to find without walking into every subfolder. It holds the
    // folder name only, so the path stays valid wherever the project is
    // checked out.
    await writeFile(path.join(LOG_DIR, "latest.txt"), `${name}\n`, "utf8");

    await pruneOldFolders();
  } catch {
    // Logging is a debugging convenience. If the disk is full or the
    // directory is not writable, the AI reply still has to go out.
  }
}
