import { mkdir, writeFile } from "fs/promises";
import path from "path";

/**
 * Captures the AI request and response to disk, so the exact payload that
 * went to (and came back from) the model can be inspected later.
 *
 * Every call to `/api/ai` writes a folder under `ai-captures/` named after the
 * timestamp and the mode, containing:
 *
 * - `request.json`  — the body the browser sent to the route
 * - `response.json` — the body the route returned to the browser
 * - `request.txt`   — the same request in a readable, human-friendly form
 *
 * This is a debugging aid for local development. The writes are best-effort:
 * a failed write must never break an AI reply, so every error is swallowed.
 */

/** Where the captures are written, relative to the project root. */
const CAPTURE_DIR = path.join(process.cwd(), "ai-captures");

/**
 * The request as it was actually handled by the route.
 *
 * This is the *effective* request — the todos are already filtered and
 * truncated, and the mode is already normalized — so the capture shows what
 * the model really received rather than whatever the browser sent.
 */
export type CaptureBody = {
  mode?: string;
  question?: string;
  todos?: string[];
  useTools?: boolean;
  history?: { role: string; content: string | null }[];
};

/**
 * Turns a request body into a readable one-line summary.
 *
 * The todos are listed one per line so the file shows what the model was
 * actually given, in the order it was sent.
 */
function describeRequest(body: CaptureBody): string {
  const lines: string[] = [];

  lines.push(`mode: ${body.mode ?? "chat"}`);
  lines.push(`question: ${body.question ?? ""}`);
  lines.push(`tools: ${body.useTools ? "enabled" : "disabled"}`);
  lines.push("");
  lines.push(`todos (${body.todos?.length ?? 0}):`);
  for (const todo of body.todos ?? []) {
    lines.push(`  - ${todo}`);
  }

  if (body.history && body.history.length > 0) {
    lines.push("");
    lines.push(`history (${body.history.length} turn(s)):`);
    for (const turn of body.history) {
      // A tool turn carries no text of its own, so it is marked rather than
      // printed as "null".
      lines.push(`  [${turn.role}] ${turn.content ?? "(tool result)"}`);
    }
  }

  return lines.join("\n");
}

/**
 * Builds the folder name for a capture.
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
 * Writes one capture folder.
 *
 * `body` is the effective request the route handled and `response` is the
 * JSON body the route returned, or the error message on failure.
 */
export async function captureExchange(
  body: CaptureBody,
  response: unknown,
  status: number,
): Promise<void> {
  try {
    const name = buildFolderName(new Date(), body.mode ?? "chat");
    const folder = path.join(CAPTURE_DIR, name);
    await mkdir(folder, { recursive: true });

    await Promise.all([
      writeFile(
        path.join(folder, "request.json"),
        JSON.stringify(body, null, 2),
        "utf8",
      ),
      writeFile(
        path.join(folder, "response.json"),
        JSON.stringify(response, null, 2),
        "utf8",
      ),
      writeFile(path.join(folder, "request.txt"), describeRequest(body), "utf8"),
    ]);

    // A small index file at the root of the capture folder makes the most
    // recent call easy to find without walking into every subfolder. It holds
    // the folder name only, so the path stays valid wherever the project is
    // checked out.
    await writeFile(
      path.join(CAPTURE_DIR, "latest.txt"),
      `${name}\n`,
      "utf8",
    );
  } catch {
    // Capturing is a debugging convenience. If the disk is full or the
    // directory is not writable, the AI reply still has to go out.
  }
}
