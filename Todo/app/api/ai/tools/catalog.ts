/**
 * The catalog: how the model finds a tool.
 *
 * The app can hold hundreds of tools, but the model is never shown all of
 * them. It is shown a handful, and when none of those fits the question it
 * calls `search_tools`, which searches this catalog and answers with a short
 * list.
 *
 * The matching is lexical — a weighted overlap over the tool's name, summary
 * and tags. There is no embedding service and no dependency, because the
 * app's only outbound call is the AI Route Handler itself.
 *
 * The lexical scorer is a safety net, not the primary matcher. The *model*
 * supplies the semantic signal by writing the query in the user's own words;
 * the scorer makes sure those words actually reach the right tool. The tags
 * are where that vocabulary lives, so writing good tags is the one bit of
 * care a tool author owes the system.
 */

import { ALL_TOOLS, TOOLS_BY_NAME } from "./registry";
import { SEARCH_TOOLS_TOOL } from "./meta";
import { exposeTool, isToolAllowed } from "./session";
import type { ToolDefinition } from "./types";
import type { ToolSession } from "./session";

/** How many tools a search returns when the model does not say. */
const DEFAULT_LIMIT = 5;

/** The most tools a search ever returns. */
const MAX_LIMIT = 10;

/**
 * How many matches are exposed to the model.
 *
 * Only the best few are loaded. Exposing every match would put the catalog
 * back into the prompt, which is the thing this whole layer exists to avoid.
 */
const MAX_LOADED = 3;

/**
 * A tool that matched a search.
 */
export type ToolSearchHit = {
  /** The tool's name, exactly as the model must call it. */
  name: string;
  /** The tool's one-line summary. */
  summary: string;
  /** The tool's domain. */
  domain: string;
  /**
   * The score that put it in the list.
   *
   * It is reported so the model can see how close the match was, but it does
   * not need to act on it.
   */
  score: number;
};

/**
 * What `search_tools` returns to the model.
 */
export type ToolSearchResult = {
  /** The matching tools, best first. */
  matches: ToolSearchHit[];
  /**
   * The names of the tools that were exposed to the model.
   *
   * The server does this on its own — the model does not have to ask for a
   * tool to be loaded. It is reported back so the model knows what it can
   * call on its next step.
   */
  loaded: string[];
  /** A note for the model, such as a hint that nothing matched. */
  note?: string;
};

/**
 * Splits a query into the words to match on.
 *
 * The words are lowercased and stripped of the punctuation a user would type
 * around them, so "add a task!" matches the tag "add". Single characters are
 * dropped: they match too much to be worth a point.
 */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length > 1);
}

/**
 * How well a tool matches the query.
 *
 * The score is a weighted sum of three signals:
 *
 * - the name contains the word (3) — a name is the strongest signal
 * - a tag matches the word (2), or contains it (1)
 * - the summary contains the word (1)
 *
 * A tool that matches *every* word gets a bonus, because otherwise a tool
 * matching one common tag beats a tool matching the whole query.
 *
 * There is deliberately no IDF and no stemming. The corpus is structured
 * metadata rather than prose, the discriminative signal is already explicit
 * in the `tags` field, and a wrong stem is worse than a missing one — a
 * missing synonym is fixed by adding a tag, which is a one-line change.
 */
export function scoreTool(tool: ToolDefinition, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;

  const name = tool.name.toLowerCase();
  const summary = tool.summary.toLowerCase();
  const tags = tool.tags.map((tag) => tag.toLowerCase());

  let score = 0;

  for (const token of queryTokens) {
    if (name.includes(token)) score += 3;

    if (tags.includes(token)) score += 2;
    else if (tags.some((tag) => tag.includes(token))) score += 1;

    if (summary.includes(token)) score += 1;
  }

  // A tool that covers every word of the query is a better match than one
  // that covers a single word of it.
  const distinct = new Set(queryTokens).size;
  const covered = queryTokens.filter(
    (token) => name.includes(token) || tags.includes(token) || summary.includes(token),
  ).length;

  if (distinct > 1 && covered === distinct) score += 2;

  return score;
}

/**
 * The tools that match the query, best first.
 *
 * A tool with a score of zero is dropped: it matched nothing, and listing it
 * would only dilute the shortlist.
 */
export function searchCatalog(query: string, limit: number = DEFAULT_LIMIT): ToolSearchHit[] {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const capped = Math.min(MAX_LIMIT, Math.max(1, limit));

  return ALL_TOOLS.map((tool) => ({ tool, score: scoreTool(tool, queryTokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, capped)
    .map((entry) => ({
      name: entry.tool.name,
      summary: entry.tool.summary,
      domain: entry.tool.domain,
      score: entry.score,
    }));
}

/**
 * A compact map of the catalog, grouped by domain.
 *
 * It is only sent when a search found nothing. The model then knows what
 * exists, without the catalog having to sit in the prompt on every request.
 */
export function buildCategoryIndex(): string {
  const byDomain = new Map<string, string[]>();

  for (const tool of ALL_TOOLS) {
    // The meta-tool is not a thing the user wants done, so it is left out of
    // the map — it would only confuse the model into searching for it.
    if (tool.name === SEARCH_TOOLS_TOOL) continue;

    const names = byDomain.get(tool.domain) ?? [];
    names.push(tool.name);
    byDomain.set(tool.domain, names);
  }

  return [...byDomain.entries()]
    .map(([domain, names]) => `${domain}: ${names.join(", ")}`)
    .join(" | ");
}

/**
 * Reads the arguments the model sent with a `search_tools` call.
 *
 * The arguments come from the model, so they are validated rather than
 * trusted. A malformed argument list is not an error — it falls back to the
 * defaults.
 */
function readSearchArgs(rawArguments: string): { query: string; limit: number } {
  let parsed: unknown = {};

  try {
    const value: unknown = JSON.parse(rawArguments);
    if (typeof value === "object" && value !== null) parsed = value;
  } catch {
    // Malformed arguments simply mean an empty query.
  }

  const source = parsed as { query?: unknown; limit?: unknown };

  const query = typeof source.query === "string" ? source.query.trim() : "";

  let limit = DEFAULT_LIMIT;
  if (typeof source.limit === "number" && Number.isFinite(source.limit)) {
    limit = Math.trunc(source.limit);
  } else if (typeof source.limit === "string" && source.limit.trim() !== "") {
    const parsedLimit = Number(source.limit);
    if (Number.isFinite(parsedLimit)) limit = Math.trunc(parsedLimit);
  }

  return { query, limit };
}

/**
 * Runs the `search_tools` tool.
 *
 * It answers with a short list of the tools that match, and it exposes the
 * best of them to the model as a side effect. That side effect is the whole
 * point: the model does not have to make a second call to *load* the tool it
 * found, because the server has already done it.
 */
export function runSearchTools(
  rawArguments: string,
  session: ToolSession,
): { result: ToolSearchResult; query: string } {
  const { query, limit } = readSearchArgs(rawArguments);

  // A repeated search does not run again. It still costs a round trip, but it
  // is deterministic, and it cannot load anything new — so a model that
  // searches in a loop cannot make the exposed set grow without bound.
  const cached = session.searched.get(query);
  if (cached !== undefined) {
    return { result: JSON.parse(cached) as ToolSearchResult, query };
  }

  const matches = searchCatalog(query, limit);

  // The best matches are exposed to the model, so it can call one on its next
  // step. This is the load half of the protocol, done by the server.
  const loaded: string[] = [];

  // Two things are filtered out *before* the slice, so neither can take one of
  // the load slots:
  //
  // - The meta-tool. It is already on the model's list, and re-exposing it
  //   would let a search chain into another search.
  // - The write tools, in the search mode. It only reads, so a write tool
  //   called there would have its proposal dropped by the browser.
  const loadable = matches.filter((hit) => {
    if (hit.name === SEARCH_TOOLS_TOOL) return false;

    const tool = TOOLS_BY_NAME.get(hit.name);
    return tool !== undefined && isToolAllowed(session, tool);
  });

  for (const hit of loadable.slice(0, MAX_LOADED)) {
    const tool = TOOLS_BY_NAME.get(hit.name);
    if (!tool) continue;

    exposeTool(session, tool);
    loaded.push(tool.name);
  }

  // The meta-tool is left out of the reported matches too. It is already on
  // the model's list, so reporting it only invites a second search — which
  // would cost a discovery round and load nothing.
  const reported = loadable;

  const result: ToolSearchResult = {
    matches: reported,
    loaded,
    ...(reported.length === 0
      ? {
          note:
            `No tool matched "${query}". The tools that exist are: ` +
            `${buildCategoryIndex()}. Call search_tools once more with different words, ` +
            "or answer from what you already have.",
        }
      : loaded.length === 0
        ? {
            note:
              "The matching tools are already among the tools you have. Call one of them " +
              "on your next step.",
          }
        : {}),
  };

  session.searched.set(query, JSON.stringify(result));

  return { result, query };
}
