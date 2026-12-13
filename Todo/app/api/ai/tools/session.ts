/**
 * The per-request state of which tools the model can see.
 *
 * This is the piece that makes the registry scale. The `tools:` array is sent
 * to the model on *every* round of *every* request, so the set of tools in it
 * has to stay small no matter how many tools the app holds.
 *
 * A session tracks two things:
 *
 * - which tools are exposed right now, and
 * - which searches the model has already run.
 *
 * The route rebuilds the `tools:` array from the session on each round. A tool
 * that is added to `exposed` becomes callable on the *next* request, which is
 * exactly what the `search_tools` meta-tool relies on: it exposes the tool it
 * found, and the model picks it up on the following round.
 *
 * The session lives for one request. Nothing is stored between requests, and
 * the client cannot inject a tool into it — the registry is the allow-list,
 * so a name that is not in the registry is ignored.
 */

import type { ToolDefinition } from "./types";

/**
 * Which tools the model can see during one request.
 */
export type ToolSession = {
  /**
   * The tools whose schema is exposed to the model right now.
   *
   * The map is keyed by tool name, so exposing a tool twice is a no-op and
   * the order the model sees them in is stable.
   */
  exposed: Map<string, ToolDefinition>;
  /**
   * The queries the model has already searched the catalog with.
   *
   * A repeated search is answered from this record rather than run again, so
   * a model that searches in a loop cannot keep reloading tools.
   */
  searched: Map<string, string>;
  /**
   * The calls the model has already made, keyed by name and arguments.
   *
   * It is recorded so the log can show what was actually used, and so a tool
   * that changes something does not propose the same change twice. Two calls
   * with different arguments are different proposals, so both are allowed.
   */
  called: Set<string>;
  /**
   * What the request is for.
   *
   * The search mode only reads, so the write tools are kept out of it — a
   * proposal the browser cannot show is worse than no proposal at all.
   */
  mode: "search" | "chat" | "brainstorm";
  /**
   * Anything a tool wants to carry to the next round.
   *
   * It lives on the session, not on the per-call context, because only the
   * session survives a tool round.
   */
  state: Map<string, unknown>;
};

/**
 * Starts a session with the always-on tools exposed.
 *
 * The always-on set is the hot path: the tools most requests need, so they
 * are available without a search round trip.
 */
export function createToolSession(
  alwaysOn: ToolDefinition[],
  mode: ToolSession["mode"] = "chat",
): ToolSession {
  const session: ToolSession = {
    exposed: new Map(),
    searched: new Map(),
    called: new Set(),
    mode,
    state: new Map(),
  };

  for (const tool of alwaysOn) {
    exposeTool(session, tool);
  }

  return session;
}

/**
 * The tools to send to the model on the next request.
 *
 * It is rebuilt from the session on every round, so a tool that was exposed a
 * round ago is still there, and a tool that has just been exposed is there
 * now.
 */
export function buildToolsPayload(session: ToolSession): ToolDefinition[] {
  return [...session.exposed.values()];
}

/**
 * Whether a tool may be exposed in this session at all.
 *
 * The rule lives here, so every path that exposes a tool goes through the
 * same gate: the always-on set, the discovery loader, and the `knownTools`
 * the browser sends back. A tool that is not allowed is never exposed, so it
 * cannot be called by accident.
 *
 * The search mode only reads. Its reply contract is one todo per line, and
 * the browser reads only that text — so a write tool called there would have
 * its proposal thrown away.
 */
export function isToolAllowed(session: ToolSession, tool: ToolDefinition): boolean {
  if (session.mode === "search" && tool.mutating === true) return false;

  return true;
}

/**
 * Exposes a tool to the model, so it becomes callable on the next request.
 *
 * A tool the session does not allow is not exposed, and the call reports it
 * by returning `false`. Exposing a tool that is already exposed also changes
 * nothing, so the caller does not have to check for that case.
 */
export function exposeTool(session: ToolSession, tool: ToolDefinition): boolean {
  if (!isToolAllowed(session, tool)) return false;
  if (session.exposed.has(tool.name)) return false;

  session.exposed.set(tool.name, tool);
  return true;
}

/**
 * Withdraws a tool from the model.
 *
 * This is how the discovery budget is enforced: once the model has searched
 * the catalog twice, `search_tools` is withdrawn, so the model cannot call it
 * a third time and cannot loop.
 */
export function withdrawTool(session: ToolSession, name: string): void {
  session.exposed.delete(name);
}
