import { NextResponse } from "next/server";
import { getTodos, initStore, setTodos, validateTodos } from "@/lib/todo-store";

/** The largest body the route accepts. */
const MAX_BODY_BYTES = 512 * 1024;

/**
 * The origin the app is served from.
 *
 * The write path compares against this rather than against the request's own
 * `Host` header. Both the `Host` and the `Origin` header come from the
 * request, so comparing them to each other only proves that the request is
 * self-consistent — which a DNS-rebinding attack satisfies, because the
 * attacker points their domain at this server and the browser then sends
 * `Host: evil.example` and `Origin: http://evil.example` together.
 *
 * Pinning to a configured origin breaks that: the attacker's origin is not
 * ours, so the comparison fails.
 *
 * Set `APP_ORIGIN` when the app is served from somewhere other than the
 * default — behind a proxy, or on a domain other than localhost.
 */
const APP_ORIGIN = process.env.APP_ORIGIN ?? `http://localhost:${process.env.PORT ?? 3000}`;

/**
 * Whether the request came from the app's own origin.
 *
 * The browser app is public — its JavaScript is served to anyone — so no
 * secret can be shipped to it and none is used here. What protects the write
 * path is that the browser sets the `Origin` header and the page's script
 * cannot change it.
 */
function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;

  try {
    return new URL(origin).origin === new URL(APP_ORIGIN).origin;
  } catch {
    return false;
  }
}

/**
 * Returns the current list.
 *
 * Reading is open: the list is not a secret. It ships in `public/data.json`
 * in the repository, and the app's AI route already sends the whole list to
 * the model on every call.
 */
export async function GET() {
  initStore();

  return NextResponse.json({ todos: getTodos() });
}

/**
 * Replaces the list.
 *
 * The browser is the only writer, so this is the one place the shared file
 * changes. The MCP server only ever reads it.
 */
export async function PUT(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Modern browsers send `Sec-Fetch-Site`. It is a second, independent check
  // on the request's origin, and it cannot be set by the page's script.
  //
  // A request that omits it comes from a client that is not a browser — a
  // curl call or a script — which cannot forge the `Origin` header either,
  // so it is allowed through.
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Requiring a JSON content type makes a cross-origin request send a CORS
  // preflight first, which the same-origin check above then refuses.
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ error: "Expected application/json." }, { status: 415 });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Too large." }, { status: 413 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const todos = validateTodos(body);
  if (!todos) {
    return NextResponse.json({ error: "Invalid todos." }, { status: 400 });
  }

  setTodos(todos);

  return NextResponse.json({ todos });
}
