/**
 * The `search_todos` tool.
 *
 * This is the only tool the AI can call. It searches the user's todo list and
 * is the mechanism the chatbot uses to look things up instead of guessing from
 * a list that was pasted into the prompt.
 *
 * The tool runs on the server, against the todos the browser sent with the
 * request. The app keeps its todos in React memory, so the list the model
 * searches is the list the caller saw when it asked.
 *
 * Two things make the search more than a substring match:
 *
 * - **Rich text query.** The query is parsed into terms and operators, so
 *   `"meeting notes"`, `meeting AND notes`, `meeting OR standup`, `-urgent`
 *   (exclusion) and `qu*` (prefix) all work. See `parseQuery`.
 * - **Pagination.** Results are returned a page at a time, along with the
 *   total count, so the model can page through a long list instead of having
 *   everything dumped into its context at once.
 *
 * The module is deliberately free of any AI-SDK types: it takes plain strings
 * and numbers and returns plain JSON. The SDK plumbing lives in `route.ts`.
 */

/** The name the model uses to call the tool. */
export const SEARCH_TODOS_TOOL = "search_todos";

/** The tool as the Chat Completions API expects it. */
export const SEARCH_TODOS_TOOL_DEFINITION = {
  type: "function" as const,
  function: {
    name: SEARCH_TODOS_TOOL,
    description:
      "Search the user's todo list with a rich text query. Use it whenever the answer depends on " +
      "which todos exist, rather than on what the user just said. The query supports quoted phrases " +
      '("meeting notes"), AND / OR operators, negation (-urgent) and prefix wildcards (qu*). ' +
      "Results are paginated: pass `page` to fetch more. Filters can narrow the search further, " +
      "for example by `done` status or a date range.",
    parameters: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description:
            "The search query. Supports quoted phrases, AND/OR operators, parentheses to group " +
            "alternatives, -term to exclude a term and term* for prefix matching. An empty query " +
            "matches every todo, which is useful with the filters alone.",
        },
        page: {
          type: "integer",
          description:
            "Which page of results to return, starting at 1. Only needed when there are more results " +
            "than fit on the first page.",
        },
        pageSize: {
          type: "integer",
          description:
            "How many results to return per page. Defaults to 20, maximum 50.",
        },
        previousQuery: {
          type: "string",
          description:
            "The query of the search this one continues. When the user refers back " +
            "to an earlier result — with words like \"those\" or \"them\" — pass the " +
            "earlier query here so the search stays on the same topic. The tool " +
            "combines it with the current query, so the current query can only " +
            "narrow the earlier one down. Pass an empty string to start a new " +
            "search that has nothing to do with the previous one.",
        },
        done: {
          type: "boolean",
          description:
            "When true, only completed todos are returned. When false, only open todos. Omit to " +
            "search both. Set this whenever the question is about which todos are done or still " +
            "open, such as \"which of those are still not done?\".",
        },
        createdAfter: {
          type: "string",
          description:
            "Only todos created on or after this date (YYYY-MM-DD). Optional filter.",
        },
        createdBefore: {
          type: "string",
          description:
            "Only todos created on or before this date (YYYY-MM-DD). Optional filter.",
        },
      },
      required: ["query"],
    },
  },
};

/** A todo as the tool sees it. */
export type ToolTodo = {
  id: string;
  text: string;
  done: boolean;
  /** ISO timestamp, when the todo carries one. */
  createdAt?: string;
};

/** The parsed shape of a rich text query. */
export type ParsedQuery = {
  /**
   * Groups of alternative terms.
   *
   * Every group has to match: a todo has to hit at least one term of *each*
   * group. A group with one term is a plain requirement; a group with several
   * terms is an `OR` set.
   *
   * The groups are kept apart rather than flattened, because two `OR` groups
   * are an intersection and not a union: `(a OR b) AND (c OR d)` has to match
   * one of a/b *and* one of c/d.
   */
  groups: string[][];
  /** Terms that must not be present. */
  none: string[];
};

/**
 * Parses a rich text query into terms and operators.
 *
 * The grammar is deliberately small — enough to be useful, small enough to be
 * predictable:
 *
 * - `word` — must contain "word"
 * - `"two words"` — must contain the exact phrase "two words"
 * - `word*` — must contain something starting with "word"
 * - `-word` — must not contain "word"
 * - `a AND b` — must contain both
 * - `a OR b` — must contain at least one
 * - `(a OR b) AND c` — must contain c and at least one of a or b
 *
 * `AND` splits the query into groups and `OR` joins terms *within* a group, so
 * AND binds tighter than OR: `a OR b AND c` means `a OR (b AND c)`.
 *
 * A space-separated list of terms is an AND within its group, because that is
 * what a search box is expected to do with "milk bread".
 *
 * An empty query parses to an empty result, which matches every todo.
 */
export function parseQuery(query: string): ParsedQuery {
  const parsed: ParsedQuery = { groups: [], none: [] };

  // The query is split on whitespace, but quoted phrases stay together.
  const tokens = tokenize(query);
  if (tokens.length === 0) return parsed;

  // The query is a sequence of groups separated by AND. Each group is a list
  // of terms joined by OR.
  const groups: string[][] = [];
  let current: string[] = [];

  const closeGroup = () => {
    if (current.length > 0) groups.push(current);
    current = [];
  };

  // Whether the next term continues the current group as an alternative, or
  // starts a new group that also has to match.
  //
  // An `OR` makes the next term an alternative. A term that follows another
  // term with no operator between them is an AND, so it starts a new group.
  let alternative = false;

  // The depth of the open parentheses. A group inside parentheses is closed
  // when the parentheses close, and the terms it holds stay together even when
  // an `AND` follows.
  let depth = 0;

  for (const token of tokens) {
    if (token.type === "open") {
      // A parenthesis starts a group of its own.
      closeGroup();
      depth++;
      alternative = false;
      continue;
    }

    if (token.type === "close") {
      // The group inside the parentheses is closed as one requirement.
      closeGroup();
      depth = Math.max(0, depth - 1);
      alternative = false;
      continue;
    }

    if (token.type === "negated") {
      parsed.none.push(token.value);
      continue;
    }

    if (token.type === "operator" && token.value === "AND") {
      // An explicit AND closes the group that came before it, unless that
      // group is still inside parentheses.
      if (depth === 0) closeGroup();
      alternative = false;
      continue;
    }

    if (token.type === "operator" && token.value === "OR") {
      // An OR joins the terms of the current group into one alternative set.
      alternative = true;
      continue;
    }

    // A term with no operator before it is an AND of the previous term, so it
    // goes into a group of its own.
    if (current.length > 0 && !alternative) {
      closeGroup();
    }

    current.push(token.value);
    alternative = false;
  }

  closeGroup();

  // Every group has to match. A group of several terms is an OR set; a group
  // of one term is a plain requirement.
  parsed.groups = groups.filter((group) => group.length > 0);

  return parsed;
}

/** A token of a rich text query. */
type QueryToken =
  | { type: "term"; value: string }
  | { type: "negated"; value: string }
  | { type: "operator"; value: "AND" | "OR" }
  | { type: "open" }
  | { type: "close" };

/**
 * Splits a query into tokens.
 *
 * Quoted phrases are kept as a single term, and the punctuation that would
 * otherwise end a term is stripped. A trailing `*` is left on the term so the
 * matcher can tell a prefix search from a plain one.
 *
 * Parentheses are their own tokens, so a group of alternatives can be closed
 * off: `(a OR b) AND c`.
 */
function tokenize(query: string): QueryToken[] {
  const tokens: QueryToken[] = [];

  // The regex walks the query once: a quoted phrase, or a run of non-space
  // characters. The quoted alternative comes first so a phrase is never split.
  const pattern = /"([^"]*)"|(\S+)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(query)) !== null) {
    const quoted = match[1];
    const bare = match[2];

    if (quoted !== undefined) {
      const phrase = quoted.trim();
      if (phrase) tokens.push({ type: "term", value: phrase });
      continue;
    }

    if (bare === undefined) continue;

    // A parenthesis may sit next to the term it belongs to, so it is split
    // off before the term is looked at.
    const parts = bare.split(/([()])/).filter((part) => part.length > 0);

    for (const part of parts) {
      if (part === "(") {
        tokens.push({ type: "open" });
        continue;
      }

      if (part === ")") {
        tokens.push({ type: "close" });
        continue;
      }

      // `AND` and `OR` are operators, but only in upper case: a lower-case
      // "and" is an ordinary word, which is what a user typing prose expects.
      if (part === "AND" || part === "OR") {
        tokens.push({ type: "operator", value: part });
        continue;
      }

      if (part.startsWith("-") && part.length > 1) {
        tokens.push({ type: "negated", value: stripTermPunctuation(part.slice(1)) });
        continue;
      }

      tokens.push({ type: "term", value: stripTermPunctuation(part) });
    }
  }

  return tokens.filter((token) => token.type !== "term" || token.value.length > 0);
}

/**
 * Removes the punctuation that would stop a term from matching.
 *
 * Only trailing punctuation is removed, plus a leading quote that a half-typed
 * phrase may have left behind. A term like `don't` keeps its apostrophe.
 */
function stripTermPunctuation(term: string): string {
  return term.replace(/^[("']+/, "").replace(/[^\w*]+$/u, "");
}

/**
 * Checks whether a todo's text contains a single term.
 *
 * A term ending in `*` is a prefix search; a term containing a space is a
 * phrase search. Both are matched case-insensitively.
 */
function matchesTerm(text: string, term: string): boolean {
  const haystack = text.toLowerCase();
  const needle = term.toLowerCase();

  if (needle.endsWith("*")) {
    const prefix = needle.slice(0, -1);
    // A bare "*" is the "match everything" wildcard. Without this it would
    // be an empty prefix, which matches nothing.
    if (prefix.length === 0) return true;
    return haystack.includes(prefix);
  }

  if (needle.includes(" ")) {
    // A quoted phrase has to appear contiguously and in order.
    return haystack.includes(needle);
  }

  return haystack.includes(needle);
}

/**
 * Checks a todo's text against a parsed query.
 *
 * Every group has to match — a todo has to hit at least one term of each
 * group — and no excluded term may match.
 */
export function matchesQuery(text: string, query: ParsedQuery): boolean {
  for (const group of query.groups) {
    const hit = group.some((term) => matchesTerm(text, term));
    if (!hit) return false;
  }

  for (const term of query.none) {
    if (matchesTerm(text, term)) return false;
  }

  return true;
}

/**
 * Works out whether the question is about the open todos or the completed
 * ones.
 *
 * The model can set the `done` filter itself, but it does not always do so:
 * a question like "which of those are still not done?" is answered with the
 * whole earlier list when the filter is left out, and the answer then claims
 * that every item is open. Reading the question is what makes that filter
 * reliable.
 *
 * Returns `undefined` when the question says nothing about the done status.
 */
export function inferDoneFilter(question: string): boolean | undefined {
  const text = question.toLowerCase();

  // The open todos. These phrases are checked first, because "not done" also
  // contains "done" and would otherwise be read as a request for the
  // completed todos.
  //
  // The patterns look for a *status*, not for the word "todo": a question like
  // "is there a todo about the dentist?" says nothing about whether that todo
  // is done, and reading it as a request for the open ones would hide the
  // completed todo.
  const openPatterns = [
    /\bnot (yet )?done\b/,
    /\bnot (yet )?completed\b/,
    /\bnot (yet )?finished\b/,
    /\bstill (open|to[ -]?do|pending|outstanding|left)\b/,
    /\bhow many .*\b(remain|remaining|left)\b/,
    /\b(remain|remaining|left)\b/,
    /\boutstanding\b/,
    /\bopen todos?\b/,
    /\bpending todos?\b/,
    /\bpending\b/,
    /\bunfinished\b/,
    /\bundone\b/,
    /\bincomplete\b/,
    /\bleft to[ -]?do\b/,
    /\bhaven'?t (yet )?(done|finished|completed)\b/,
    /\bwhat'?s left\b/,
    /\bwhat do i still (need|have)\b/,
    /\banything (i )?(still|left)\b/,
    /\bwhat'?s (still )?to[ -]?do\b/,
    /\bwhat (is|are) (still )?to[ -]?do\b/,
    /\bshow me (my )?(still )?to[ -]?do\b/,
  ];

  for (const pattern of openPatterns) {
    if (pattern.test(text)) return false;
  }

  // The completed todos.
  const donePatterns = [
    /\b(done|completed|finished|checked off)\b/,
    /\balready (done|completed|finished|finish|do|did)\b/,
    /\bwhich .*\b(done|completed|finished)\b/,
    /\bwhat did i (finish|complete|do)\b/,
    /\bcompleted todos?\b/,
    /\bfinished todos?\b/,
  ];

  for (const pattern of donePatterns) {
    if (pattern.test(text)) return true;
  }

  return undefined;
}

/** The limits the tool enforces on its own arguments. */
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;
const MAX_PAGE = 1000;

/** The arguments the model passes to the tool. */
export type SearchTodosArgs = {
  query?: unknown;
  page?: unknown;
  pageSize?: unknown;
  done?: unknown;
  createdAfter?: unknown;
  createdBefore?: unknown;
  /**
   * The query of the previous search, when this search continues it.
   *
   * The tool merges it into the current query, so a follow-up that narrows
   * the earlier search — "which of those are still open?" — keeps the earlier
   * topic instead of matching every todo.
   */
  previousQuery?: unknown;
};

/** One todo in a result page. */
export type SearchResult = {
  id: string;
  text: string;
  done: boolean;
  createdAt?: string;
};

/** What the tool returns to the model. */
export type SearchTodosResult = {
  /** The todos on this page. */
  results: SearchResult[];
  /** How many todos matched the query in total, across all pages. */
  total: number;
  /** Which page was returned. */
  page: number;
  /** How many results are on a page. */
  pageSize: number;
  /** How many pages there are in total. */
  totalPages: number;
  /** Whether another page follows this one. */
  hasMore: boolean;
  /**
   * The filters that were applied, when there were any.
   *
   * They are reported back so the model can tell that a search was narrowed
   * to the open todos, even when it did not ask for that itself.
   */
  filter?: { done: boolean };
  /**
   * The query the search actually ran, after the earlier query was merged in.
   *
   * It is reported back so the caller can carry the *effective* topic of a
   * search forward. Carrying the raw query instead would drop the earlier
   * terms on the next follow-up.
   */
  effectiveQuery?: string;
  /**
   * A short note for the model, such as a hint that there are more results to
   * fetch. It is a separate field so the model never has to parse prose to
   * find the structured data.
   */
  note?: string;
};

/**
 * Merges a continuing query into the query it continues.
 *
 * The continuing query can only narrow the earlier one down: the earlier
 * query's terms are kept, and the new query's terms are added to them.
 *
 * Every part of the earlier query survives the merge:
 *
 * - its required terms stay required
 * - its alternative terms stay alternatives, so `meeting OR standup` is not
 *   turned into `meeting AND standup`, which would ask for a todo containing
 *   both and match almost nothing
 * - its excluded terms stay excluded, so `-urgent` is not lost
 *
 * The two queries are merged as *groups*, not as a flat list of terms: the
 * groups of the earlier query and the groups of the current query are all
 * kept, and a todo has to match one term of every group. Flattening them
 * would turn `(a OR b)` continued by `(c OR d)` into `a OR b OR c OR d`, which
 * is a wider search rather than a narrower one.
 *
 * An empty current query means the search is "the same as before", so the
 * earlier query is used on its own.
 */
function mergeQueries(previousQuery: string, query: string): string {
  const previous = previousQuery.trim();
  const current = query.trim();

  if (!previous) return current;
  if (!current) return previous;

  const previousTerms = parseQuery(previous);
  const currentTerms = parseQuery(current);

  // Every group of both queries has to match. The groups are kept in order and
  // only exact duplicates are dropped, because two groups with the same terms
  // are the same requirement.
  const groups: string[][] = [...previousTerms.groups];

  for (const group of currentTerms.groups) {
    const duplicate = groups.some(
      (existing) =>
        existing.length === group.length &&
        existing.every((term, index) => term === group[index]),
    );

    if (!duplicate) groups.push(group);
  }

  // The excluded terms of both queries stay excluded.
  const excluded = [
    ...previousTerms.none,
    ...currentTerms.none.filter((term) => !previousTerms.none.includes(term)),
  ];

  const parts: string[] = [];

  for (const group of groups) {
    if (group.length === 1) {
      parts.push(quote(group[0]));
      continue;
    }

    // A group of alternatives is parenthesized, so that the `AND` that
    // joins the groups does not bind into the group and change its meaning.
    parts.push(`(${group.map(quote).join(" OR ")})`);
  }

  for (const term of excluded) {
    parts.push(`-${quote(term)}`);
  }

  return parts.join(" AND ") || previous;
}

/**
 * Quotes a term so it is matched as a single phrase.
 *
 * A term that is already quoted, or that holds a wildcard, is left alone.
 */
function quote(term: string): string {
  if (term.startsWith('"') && term.endsWith('"')) return term;
  if (term.endsWith("*")) return term;
  return `"${term}"`;
}

/**
 * Reads a boolean argument, returning `undefined` when it was not given.
 *
 * The model may send a boolean, a string like `"true"` or a number, so the
 * value is coerced rather than trusted.
 */
function readBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  if (value === 1) return true;
  if (value === 0) return false;
  return undefined;
}

/**
 * Reads an integer argument, clamping it to a sane range.
 *
 * A missing or null argument falls back to the default. `Number(null)` is `0`,
 * so null has to be checked before the value is coerced — otherwise a null
 * page size would become 1 and the model would page through the list one
 * result at a time.
 */
function readInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined || value === "") return fallback;

  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * Reads a date argument as a comparable timestamp.
 *
 * An unparseable date is ignored rather than treated as the extreme value, so
 * a typo in the filter cannot silently hide every todo.
 */
function readDate(value: unknown): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Runs the `search_todos` tool.
 *
 * The arguments come from the model, so every one of them is validated before
 * it is used. The result is plain JSON, which is what the API sends back as
 * the tool's result message.
 */
export function runSearchTodos(
  todos: ToolTodo[],
  args: SearchTodosArgs,
  question?: string,
): SearchTodosResult {
  const query = typeof args.query === "string" ? args.query : "";
  const page = readInteger(args.page, 1, 1, MAX_PAGE);
  const pageSize = readInteger(args.pageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const createdAfter = readDate(args.createdAfter);
  const createdBefore = readDate(args.createdBefore);

  // The model can set the done filter itself. When it does not, the question
  // decides: a question about the todos that are "still not done" means the
  // open ones, however the model phrased the search.
  const modelDone = readBoolean(args.done);
  const done = modelDone ?? (question ? inferDoneFilter(question) : undefined);

  // A search that continues an earlier one keeps the earlier terms. The
  // current query is added to them, so "which of those are open?" narrows
  // the earlier topic instead of matching every todo.
  const previousQuery = typeof args.previousQuery === "string" ? args.previousQuery : "";
  const effectiveQuery = mergeQueries(previousQuery, query);

  const parsedQuery = parseQuery(effectiveQuery);

  const matches = todos.filter((todo) => {
    if (done !== undefined && todo.done !== done) return false;

    if (createdAfter !== undefined) {
      const created = todo.createdAt ? Date.parse(todo.createdAt) : undefined;
      if (created === undefined || Number.isNaN(created)) return false;
      if (created < createdAfter) return false;
    }

    if (createdBefore !== undefined) {
      const created = todo.createdAt ? Date.parse(todo.createdAt) : undefined;
      if (created === undefined || Number.isNaN(created)) return false;
      if (created > createdBefore) return false;
    }

    return matchesQuery(todo.text, parsedQuery);
  });

  const total = matches.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const start = (page - 1) * pageSize;
  const results = matches.slice(start, start + pageSize);

  const result: SearchTodosResult = {
    results: results.map((todo) => ({
      id: todo.id,
      text: todo.text,
      done: todo.done,
      ...(todo.createdAt ? { createdAt: todo.createdAt } : {}),
    })),
    total,
    page,
    pageSize,
    totalPages,
    hasMore: start + results.length < total,
  };

  // The filters that were applied are part of the result, so the model can
  // see that a search was narrowed to the open todos even when it did not
  // ask for that itself.
  if (done !== undefined) {
    result.filter = { done };
  }

  // The query the search actually ran. The caller carries this forward as the
  // topic of the search, so it has to be the merged query rather than the
  // one the model sent.
  if (effectiveQuery) {
    result.effectiveQuery = effectiveQuery;
  }

  if (result.hasMore) {
    result.note = `Showing ${results.length} of ${total} matches. Call search_todos again with page=${
      page + 1
    } for the next page.`;
  } else if (total === 0) {
    result.note = "No todos matched the query.";
  }

  return result;
}

/**
 * Parses the JSON arguments the model sent with a tool call.
 *
 * A model can send malformed arguments, so a parse failure is not an error:
 * it falls back to an empty argument set, which searches every todo.
 */
export function parseToolArguments(raw: string): SearchTodosArgs {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return parsed as SearchTodosArgs;
  } catch {
    return {};
  }
}
