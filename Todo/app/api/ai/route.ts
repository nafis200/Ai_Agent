import { NextResponse } from "next/server";
import OpenAI from "openai";
import { matchSearchPicks, readSearchMatches, type AiToolCall } from "@/components/aiReply";
import { captureExchange } from "./capture";
import { logExchange, type AiLogErrorKind } from "./log";
import { logSearchExchange, toToolDiscoveries, toToolSearches } from "./chat-log";
import { parseToolArguments } from "./tools";
import { runSearchTools } from "./tools/catalog";
import { SEARCH_TOOLS_TOOL } from "./tools/meta";
import { ALWAYS_ON_TOOLS, TOOLS_BY_NAME, toWireTool } from "./tools/registry";
import {
  buildToolsPayload,
  createToolSession,
  exposeTool,
  withdrawTool,
  type ToolSession,
} from "./tools/session";
import { SEARCH_TODOS_TOOL } from "./tools/todos/search-todos";
import type { ToolContext, ToolTodo } from "./tools/types";

/**
 * The AI gateway for the whole app.
 *
 * This file is the only place in the project that talks to a model. It holds
 * the OpenRouter client, the prompts and the request validation, so the two AI
 * features (`AiSearchBar` and `AiAssistant`) share one endpoint and one set of
 * rules instead of scattering the logic across several modules.
 *
 * It runs on the server only: the API key is read from the environment and
 * never reaches the browser.
 */

/** The OpenRouter gateway that fronts the model. */
const BASE_URL = "https://openrouter.ai/api/v1";

/** The model used for todo search and chat. */
const DEFAULT_MODEL = "nvidia/nemotron-3.5-super-vl:free";

/**
 * Models the integration is known to work with.
 *
 * The model id carries the `:free` suffix, which OpenRouter uses to route to
 * the free tier. It is a vision-language model, but the app only sends text.
 */
const MODELS = [DEFAULT_MODEL] as const;

type AiModel = (typeof MODELS)[number];

/**
 * Token budgets per mode.
 *
 * The model is a reasoning model, so `max_tokens` has to cover both its
 * thinking and the answer. Measured against this model, reasoning alone ran
 * to roughly 1000 tokens for a short question, and a 1024-token budget
 * truncated the answer mid-sentence. The budgets below leave enough room for
 * the reasoning plus a complete answer.
 */
const DEFAULT_MAX_TOKENS = 4096;
/** Search can list many todos, so it needs the largest budget. */
const SEARCH_MAX_TOKENS = 8192;
/** Brainstorm replies are the longest, because the user can ask anything. */
const BRAINSTORM_MAX_TOKENS = 8192;

export type AiMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

/**
 * A tool call the model asked for.
 *
 * It is recorded separately from the reply so the browser can show what the
 * AI actually searched for, and so the log shows the same.
 *
 * The shape is the one declared in `components/aiReply.ts`, so the server and
 * the browser cannot drift apart.
 */
export type { AiToolCall } from "@/components/aiReply";

/**
 * A message the model sent, together with any tool calls it made.
 *
 * The API requires the assistant turn that carried a tool call to be sent back
 * verbatim when the tool's result is supplied, so the raw tool call is kept
 * rather than reconstructed.
 */
type ChatTurn = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAI.Chat.Completions.ChatCompletionMessageToolCall[];
  tool_call_id?: string;
};

export type AiUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type AiCompletion = {
  text: string;
  model: string;
  /**
   * Always `"stop"`: a reply that was cut short is raised as an error
   * instead, so a truncated answer can never be mistaken for a complete one.
   */
  finishReason: "stop";
  usage: AiUsage;
  /** The model's own reasoning, when the provider returns it separately. */
  reasoning?: string;
};

/** Thrown when the upstream rejects the request or the call cannot be made. */
class AiApiError extends Error {
  readonly status: number;
  /**
   * The raw upstream exchange, when the failure happened after a request was
   * sent. It is carried on the error so the caller can log it.
   */
  readonly upstream?: UpstreamCapture;
  /** The payload that was sent upstream, when it was built. */
  readonly upstreamRequest?: UpstreamRequestPayload;

  constructor(
    message: string,
    status: number,
    upstream?: UpstreamCapture,
    upstreamRequest?: UpstreamRequestPayload,
  ) {
    super(message);
    this.name = "AiApiError";
    this.status = status;
    this.upstream = upstream;
    this.upstreamRequest = upstreamRequest;
  }
}

/**
 * The raw upstream exchange, as it went over the wire.
 *
 * The OpenAI SDK gives no way to read the raw response body: both
 * `asResponse()` and `withResponse()` hand back a `Response` whose body the
 * SDK has already consumed while parsing it. Intercepting `fetch` is the only
 * place where the request body and the untouched response body are both still
 * available, so `createCapturingFetch` fills this in.
 */
type UpstreamCapture = {
  /** The exact JSON string that was sent to the provider. */
  requestBody?: string;
  /** The status the provider answered with. */
  responseStatus?: number;
  /** The provider's response body, verbatim. */
  responseBody?: string;
  /** The provider's request id, when it sent one. */
  requestId?: string;
  /** The SDK's parsed view of the response. */
  parsed?: unknown;
  /** How long the upstream call took, in milliseconds. */
  durationMs?: number;
};

/** The payload sent to the provider. */
type UpstreamRequestPayload = {
  model: string;
  messages: ChatTurn[];
  max_tokens: number;
  /** The tools the model was offered, when any. */
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
};

/**
 * Reads the API key from the environment.
 *
 * The key is read lazily on every call so the process picks up a value that
 * was exported after this module was imported.
 */
function getApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) {
    throw new AiApiError(
      "OPENROUTER_API_KEY is not set on the server. Add it to your .env file as " +
        'OPENROUTER_API_KEY="sk-or-v1-..." (no quotes needed around the value), then restart the dev server — ' +
        "the environment is only read at startup.",
      0,
    );
  }
  return key;
}

/**
 * The `fetch` implementation the SDK expects.
 *
 * The SDK declares this type internally but does not export it from the
 * package root, so it is spelled out here rather than reaching into the
 * package's internals.
 */
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Builds a `fetch` that records the raw upstream exchange.
 *
 * The OpenAI SDK hands the request body to `fetch` already serialized to JSON,
 * so `init.body` is the exact payload that goes on the wire. The response body
 * is read from a clone, taken before the SDK reads the original, so the SDK's
 * own parsing is unaffected.
 *
 * The request headers are deliberately **not** recorded: they carry the
 * `Authorization: Bearer` header with the API key.
 *
 * When the SDK retries a failed request, this runs again and overwrites the
 * previous attempt. The last attempt is kept, because that is the one whose
 * response became the answer.
 */
function createCapturingFetch(captured: UpstreamCapture): FetchLike {
  return async (input, init) => {
    const started = Date.now();

    if (typeof init?.body === "string") {
      captured.requestBody = init.body;
    }

    const response = await fetch(input, init);

    captured.responseStatus = response.status;
    captured.requestId = response.headers.get("x-request-id") ?? undefined;

    try {
      // The clone is read here; the original is left untouched for the SDK.
      captured.responseBody = await response.clone().text();
    } catch {
      // A body that cannot be cloned simply is not captured.
    }

    captured.durationMs = Date.now() - started;

    return response;
  };
}

/**
 * Builds the OpenRouter client.
 *
 * The SDK defaults to a 10-minute timeout with 2 retries, which would pin a
 * server slot for a long time on a slow upstream. A short timeout and a single
 * retry keep a stalled request from holding the route open.
 */
function createClient(apiKey: string = getApiKey(), captured?: UpstreamCapture): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: BASE_URL,
    timeout: 30_000,
    maxRetries: 1,
    ...(captured ? { fetch: createCapturingFetch(captured) } : {}),
  });
}

/**
 * Reads the model's reasoning out of a chat completion message.
 *
 * The OpenAI SDK's `ChatCompletionMessage` type does not declare `reasoning`,
 * but reasoning models return it as an extra field on the message. It is read
 * defensively and only when it is actually a string.
 */
function readReasoning(message: { content?: unknown }): string | undefined {
  const reasoning = (message as { reasoning?: unknown }).reasoning;
  if (typeof reasoning !== "string") return undefined;
  return reasoning.trim() || undefined;
}

/**
 * How many times the model may call a tool before it has to answer.
 *
 * Each round trip is a second call to the model, so the limit keeps a
 * confused model from searching forever. In practice one or two rounds are
 * enough: the tool returns the total count and the next page number, so the
 * model can fetch what it needs in a single extra call.
 *
 * The loop runs one round beyond this, and that last round is the one the
 * model answers in. A model that asks for a tool on every round never gets
 * there, and that is reported as a runaway search.
 */
const MAX_TOOL_ROUNDS = 6;

/**
 * How many times the model may search the tool catalog.
 *
 * Discovery is budgeted separately from execution, because the two are not
 * the same thing: a search for a tool is a step on the way to a tool call,
 * not the work itself. Counting them together would let a model spend its
 * whole budget looking for a tool and never call one.
 *
 * After the budget runs out the meta-tool is *withdrawn* from the set of
 * tools the model can see, so it cannot be called again at all. That is
 * stronger than refusing the call: the model is not offered a tool that
 * always fails.
 */
const MAX_DISCOVERY_ROUNDS = 2;

/**
 * How many tool names the browser may claim to already know.
 *
 * The list is a hint, not a grant: every name is checked against the
 * registry, so a browser can only name tools that really exist. The cap
 * keeps a long list from becoming a way to flood the request.
 */
const MAX_KNOWN_TOOLS = 20;

/**
 * Reads the query out of a tool call's arguments.
 */
function readQuery(rawArguments: string): string | undefined {
  const args = parseToolArguments(rawArguments);
  return typeof args.query === "string" && args.query.trim() ? args.query : undefined;
}

/**
 * Reads the effective query out of a tool result.
 *
 * The result carries the query the search actually ran, which is the earlier
 * query merged with the current one. That is the topic a follow-up search
 * continues; the raw query the model sent would drop the earlier terms.
 */
function readEffectiveQuery(result: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(result);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value = (parsed as { effectiveQuery?: unknown }).effectiveQuery;
    if (typeof value === "string" && value.trim()) return value;
  } catch {
    // A result that is not JSON carries no query.
  }
  return undefined;
}

/**
 * Builds a reply out of the tool's own results.
 *
 * The search mode's reply is the list of todos the tool found, one per line.
 * When the model keeps searching instead of answering, that list is already
 * there in the tool's result — so the reply is built from it rather than the
 * whole request being failed.
 *
 * The last search that matched something wins: a later search that found
 * nothing would otherwise throw away a good result.
 *
 * Returns `undefined` when no search matched anything, because there is
 * nothing to reply with then.
 */
function fallbackFromToolCalls(toolCalls: AiToolCall[]): string | undefined {
  for (let i = toolCalls.length - 1; i >= 0; i--) {
    const call = toolCalls[i];

    try {
      const parsed: unknown = JSON.parse(call.result);
      if (typeof parsed !== "object" || parsed === null) continue;

      const results = (parsed as { results?: unknown }).results;
      if (!Array.isArray(results)) continue;

      const lines: string[] = [];

      for (const entry of results) {
        if (typeof entry !== "object" || entry === null) continue;
        const text = (entry as { text?: unknown }).text;
        if (typeof text === "string" && text.trim()) lines.push(`- ${text.trim()}`);
      }

      if (lines.length > 0) return lines.join("\n");
    } catch {
      // A result that is not JSON carries no todos.
    }
  }

  return undefined;
}

/**
 * Reads a proposed change out of a tool's result.
 *
 * The write tools return `{ intent, text, done }`, so the intent can be read
 * straight off the result. This mirrors `readToolIntent` on the client, but it
 * lives on the server so the route can recognize a proposal it is about to
 * throw away.
 */
function readIntentFromResult(result: string): { text: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(result);
    if (typeof parsed !== "object" || parsed === null) return undefined;

    const source = parsed as { intent?: unknown; text?: unknown };
    if (source.intent !== "create" && source.intent !== "complete") return undefined;
    if (typeof source.text !== "string" || !source.text.trim()) return undefined;

    return { text: source.text.trim() };
  } catch {
    return undefined;
  }
}

/**
 * Finds the query of the most recent search in the conversation.
 *
 * The earlier turns carry the tool calls the model made, followed by the tool
 * results. The result holds the *effective* query — the earlier query merged
 * with the one the model sent — so it is preferred over the raw arguments.
 * Reading only the raw arguments would drop the earlier terms at every
 * request boundary, and a follow-up would silently widen back to everything.
 */
function findLastQuery(turns: ChatTurn[]): string | undefined {
  // The tool result of a call follows the assistant turn that made it, so the
  // turns are walked backwards and the first result found is the last search.
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.role !== "tool" || typeof turn.content !== "string") continue;

    const effective = readEffectiveQuery(turn.content);
    if (effective) return effective;
  }

  // No result carried a query, so fall back to the arguments of the calls.
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (!turn.tool_calls) continue;

    for (const call of turn.tool_calls) {
      if (call.type !== "function") continue;
      if (call.function.name !== SEARCH_TODOS_TOOL) continue;

      const query = readQuery(call.function.arguments);
      if (query) return query;
    }
  }

  return undefined;
}

/**
 * Runs the tool the model asked for and returns its result as a JSON string.
 *
 * The dispatcher is generic. The registry decides what a tool does; the
 * dispatcher only handles the two things that are true of every tool — that an
 * unknown name is an error the model can recover from, and that a handler
 * which throws is an error result rather than a failed request.
 *
 * The meta-tool is the one exception, because it is the only tool that
 * changes what the model can do next: it searches the catalog and exposes
 * what it finds. That is why it is handled here rather than through the
 * registry — the registry has no way to reach the session.
 */
async function executeToolCall(
  name: string,
  rawArguments: string,
  ctx: ToolContext,
  session: ToolSession,
): Promise<string> {
  // The meta-tool is special: it is the one tool that changes what the model
  // can do next, so it is handled before the normal lookup.
  if (name === SEARCH_TOOLS_TOOL) {
    const { result } = runSearchTools(rawArguments, session);
    return JSON.stringify(result);
  }

  const tool = session.exposed.get(name);

  if (!tool) {
    return JSON.stringify({
      error:
        `Tool "${name}" is not available. Call "${SEARCH_TOOLS_TOOL}" to find the right tool, ` +
        "then call it on the next step.",
    });
  }

  // A tool that changes something does not propose the *same* change twice.
  // The model sometimes re-issues a call it already made, and two identical
  // cards would be one too many.
  //
  // The guard is keyed on the arguments, not on the tool name: "add milk and
  // add eggs" is two calls to the same tool with different arguments, and
  // both of them are legitimate.
  const callKey = `${name}:${rawArguments}`;

  if (tool.mutating === true && session.called.has(callKey)) {
    return JSON.stringify({
      error: `You already made this exact proposal. The card you made is still on screen.`,
    });
  }

  session.called.add(callKey);

  try {
    const args = parseToolArguments(rawArguments);
    return JSON.stringify(await tool.handler(args, ctx));
  } catch (error) {
    // A tool that fails does not fail the request. The model is told what
    // went wrong and gets another turn.
    return JSON.stringify({
      error: error instanceof Error ? error.message : "The tool failed.",
    });
  }
}

/**
 * Sends a request to the Chat Completions API and returns the assistant's reply.
 *
 * The system prompt is sent as a leading `system` message, which is how the
 * Chat Completions API expects guidance to be delivered.
 *
 * When tools are available, the model may call one. The call is executed here
 * and its result is sent back, and the model is asked again — up to
 * `MAX_TOOL_ROUNDS` times — until it produces an answer. This is the standard
 * tool-calling loop of the Chat Completions API.
 *
 * The tools the model is offered are **rebuilt on every round** from the
 * session, rather than fixed for the whole request. That is what lets the
 * model reach a tool it did not know about at the start: the `search_tools`
 * meta-tool exposes the tool it found, and the next round's payload carries
 * that tool's schema. A tool the model has no use for never reaches the
 * prompt at all, so the cost of the request does not grow with the size of
 * the catalog.
 *
 * The raw upstream exchange is returned alongside the reply, and is attached to
 * every error that is thrown, so the caller can log the whole call whether it
 * succeeded or failed.
 */
async function createAiCompletion(
  chatMessages: ChatTurn[],
  options: {
    model?: AiModel;
    maxTokens?: number;
    system?: string;
    /**
     * Whether the model may call tools at all.
     *
     * When this is false the model is sent no tools, so it answers from the
     * prompt alone.
     */
    useTools?: boolean;
    /**
     * The names of the tools the browser already knows about.
     *
     * The browser sends the tools that were used earlier in the conversation,
     * so a follow-up question does not have to search for them again. Every
     * name is checked against the registry, so a browser can only name tools
     * that really exist.
     */
    knownTools?: string[];
    /** The todos the tools search. */
    toolTodos?: ToolTodo[];
    /** The mode the request came in. Tools behave differently per mode. */
    mode?: "search" | "chat" | "brainstorm";
    /**
     * The user's question, used to work out a filter the model left out.
     */
    question?: string;
    /**
     * Whether a search that does not name a `previousQuery` continues the
     * previous one.
     *
     * The chat modes want this: a follow-up question stays on the topic of
     * the earlier search. The search mode does not: there every tool round is
     * the model refining one query, so merging would narrow every retry.
     */
    mergeFollowUpQueries?: boolean;
  } = {},
): Promise<
  AiCompletion & {
    upstream: UpstreamCapture;
    upstreamRequest: UpstreamRequestPayload;
    toolCalls: AiToolCall[];
  }
> {
  const {
    model = DEFAULT_MODEL,
    maxTokens = DEFAULT_MAX_TOKENS,
    system,
    useTools = false,
    knownTools,
    toolTodos = [],
    question,
    mergeFollowUpQueries = true,
  } = options;

  // The system prompt goes first in `messages`, which is how the Chat
  // Completions API expects guidance to be delivered. It must NOT also be
  // repeated in the user turn: that would send the prompt twice and weaken the
  // strict output contracts (such as "reply with exactly: NO_MATCH") the search
  // mode relies on.
  const messages: ChatTurn[] = [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    // The tool turns are kept exactly as they are, because a tool turn has to
    // point back at the assistant turn that asked for it.
    ...chatMessages.filter((m) => m.role !== "system"),
  ];

  // The session tracks which tools the model can see. It starts with the
  // always-on set — the tools most requests need — so the common case costs
  // no discovery round trip.
  //
  // The mode rule lives in the session, so the always-on set, the discovery
  // loader and the `knownTools` below all go through the same gate. The
  // search mode only reads: its reply contract is one todo per line, and the
  // browser reads only that text — so a write tool called there would have
  // its proposal thrown away.
  const session = createToolSession(useTools ? ALWAYS_ON_TOOLS : [], options.mode ?? "chat");

  // The tools the browser already knows about are exposed up front, so a
  // follow-up question does not have to search for them again. The names are
  // checked against the registry, so a browser cannot inject a tool: it can
  // only name tools that already exist — and `exposeTool` applies the mode
  // rule, so a browser cannot smuggle a write tool into the search mode.
  for (const name of (knownTools ?? []).slice(0, MAX_KNOWN_TOOLS)) {
    const tool = TOOLS_BY_NAME.get(name);
    if (tool) exposeTool(session, tool);
  }

  const captured: UpstreamCapture = {};
  const upstreamRequest: UpstreamRequestPayload = {
    model,
    messages,
    max_tokens: maxTokens,
  };

  // Every tool call the model made, in order, for the log and the browser.
  const toolCalls: AiToolCall[] = [];

  try {
    // The client is built inside the `try` so that a missing API key — which
    // `getApiKey` throws — is turned into an error that carries the capture
    // and can be logged.
    const client = createClient(getApiKey(), captured);

    // The conversation so far, including the tool turns. It grows as the model
    // asks for tools and their results come back.
    const turns: ChatTurn[] = [...messages];

    // The model's answer to the conversation, once it stops asking for tools.
    let text = "";
    let finishReason: string | undefined;
    let responseModel: string = model;
    let usage = { inputTokens: 0, outputTokens: 0 };
    let reasoning: string | undefined;

    // The query of the most recent search. It seeds the follow-up searches
    // within this request, and it is carried over from the earlier turns of
    // the conversation so a follow-up question stays on the same topic.
    let lastQuery = findLastQuery(chatMessages);

    // Whether the model kept asking for tools until the round limit ran out.
    // It is tracked so the loop is reported as a runaway search rather than
    // as an empty reply.
    let exhausted = false;

    // How many times the model has searched the tool catalog. Discovery is
    // budgeted separately from execution so that looking for a tool cannot
    // use up the rounds the tool call itself needs.
    let discoveryRounds = 0;

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      // The tools the model is offered are rebuilt every round. A tool that
      // was exposed a round ago is still there, and a tool that has just been
      // exposed is there now.
      const exposed = buildToolsPayload(session);
      const wireTools = exposed.map(toWireTool);

      if (wireTools.length > 0) {
        upstreamRequest.tools = wireTools;
      }

      const response = await client.chat.completions.create({
        model,
        messages: turns as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
        max_tokens: maxTokens,
        ...(wireTools.length > 0 ? { tools: wireTools } : {}),
      });

      // The SDK's own view of the response, kept alongside the raw body so the
      // two can be compared.
      captured.parsed = response;

      const choice = response.choices[0];

      // This model is a *reasoning* model: it spends a large part of its token
      // budget thinking, and only then emits the answer. When the budget runs
      // out during that thinking phase the provider returns `finish_reason:
      // "length"` with `content` still null — there is no answer at all, not
      // merely a short one. That is reported as an error rather than as an
      // empty reply, so the client can tell the two apart.
      if (choice?.finish_reason === "length") {
        throw new AiApiError(
          "The AI reply was cut off before it finished thinking. Try again, or ask a shorter question.",
          502,
          captured,
          upstreamRequest,
        );
      }

      responseModel = response.model ?? model;
      usage = {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
      };

      const requestedCalls = choice?.message.tool_calls ?? [];

      // The model asked for a tool: run it, send the result back and ask again.
      if (choice?.finish_reason === "tool_calls" && requestedCalls.length > 0) {
        // The assistant turn that carried the tool call has to be sent back
        // verbatim, so it is kept exactly as the provider returned it.
        turns.push({
          role: "assistant",
          content: choice.message.content ?? null,
          tool_calls: requestedCalls,
        });

        for (const call of requestedCalls) {
          // The SDK types a tool call as a union of the function form and the
          // custom-tool form. Only the function form carries the name and the
          // arguments this app knows how to run, so the other form is
          // answered with an error instead of being executed.
          if (call.type !== "function") {
            const result = JSON.stringify({
              error: `Unsupported tool call type "${call.type}".`,
            });

            toolCalls.push({
              name: "unknown",
              arguments: JSON.stringify({ type: call.type }),
              result,
            });

            turns.push({
              role: "tool",
              content: result,
              tool_call_id: call.id,
            });

            continue;
          }

          // The context every tool handler receives. It is rebuilt for each
          // call, because `previousQuery` changes as the searches run.
          const ctx: ToolContext = {
            todos: toolTodos,
            question,
            previousQuery: lastQuery,
            mergeFollowUpQueries,
            // The session's own map, so a tool can carry something to the
            // next round.
            state: session.state,
          };

          // The meta-tool is budgeted on its own. Once the budget is spent
          // it is withdrawn from the set of tools the model can see, so the
          // model is not even offered a tool that always fails.
          if (call.function.name === SEARCH_TOOLS_TOOL && discoveryRounds >= MAX_DISCOVERY_ROUNDS) {
            withdrawTool(session, SEARCH_TOOLS_TOOL);

            toolCalls.push({
              name: call.function.name,
              arguments: call.function.arguments,
              result: JSON.stringify({
                error:
                  "You have already looked for tools. Use one of the tools you now have, " +
                  "or answer from what you already know.",
              }),
            });

            turns.push({
              role: "tool",
              content: JSON.stringify({
                error:
                  "You have already looked for tools. Use one of the tools you now have, " +
                  "or answer from what you already know.",
              }),
              tool_call_id: call.id,
            });

            continue;
          }

          if (call.function.name === SEARCH_TOOLS_TOOL) {
            discoveryRounds++;
          }

          const result = await executeToolCall(
            call.function.name,
            call.function.arguments,
            ctx,
            session,
          );

          // The topic that a later search continues is the query the search
          // actually ran, which is the earlier query merged with this one.
          // Carrying the raw query instead would drop the earlier terms on
          // the next follow-up.
          //
          // The topic is only carried forward when the searches are merged.
          // Without the merging there is no topic to carry: each search stands
          // on its own.
          if (mergeFollowUpQueries) {
            lastQuery = readEffectiveQuery(result) ?? lastQuery;
          }

          toolCalls.push({
            name: call.function.name,
            arguments: call.function.arguments,
            result,
          });

          turns.push({
            role: "tool",
            content: result,
            tool_call_id: call.id,
          });
        }

        // The upstream payload grows with every round, so the recorded request
        // is the one that was actually sent last.
        upstreamRequest.messages = turns;

        // The model asked for a tool on the last round it was allowed, so it
        // never got to answer.
        if (round === MAX_TOOL_ROUNDS) exhausted = true;

        continue;
      }

      if (!choice || choice.finish_reason !== "stop") {
        throw new AiApiError(
          `The model did not complete the request (finish_reason: ${choice?.finish_reason ?? "none"}).`,
          502,
          captured,
          upstreamRequest,
        );
      }

      text = (choice.message.content ?? "").trim();
      finishReason = choice.finish_reason;
      reasoning = readReasoning(choice.message);
      break;
    }

    // The model asked for a tool on every round and never answered. That is
    // a runaway search, not an empty reply, and it is reported as such.
    //
    // Two cases are rescued instead of thrown away:
    //
    // - A proposed change. A write tool returns `{ intent, text, done }`, and
    //   the browser turns that into a confirm card. The model proposed it
    //   already, so the request is a success even though the model never got
    //   around to explaining it in prose.
    // - The search mode. There the tool's own result *is* the answer, so a
    //   runaway search falls back to the last result instead of throwing away
    //   a search that already worked.
    if (exhausted) {
      const proposal = toolCalls
        .map((call) => readIntentFromResult(call.result))
        .find((intent) => intent !== undefined);

      if (proposal) {
        text = "I proposed a change to your list.";
      } else {
        const fallback = fallbackFromToolCalls(toolCalls);

        if (fallback === undefined) {
          throw new AiApiError(
            "The AI kept searching instead of answering. Try asking a more specific question.",
            502,
            captured,
            upstreamRequest,
          );
        }

        text = fallback;
      }
    }

    // A completed response with no text is not a usable answer either.
    if (!text) {
      throw new AiApiError("The model returned an empty reply.", 502, captured, upstreamRequest);
    }

    return {
      text,
      model: responseModel,
      finishReason: "stop",
      usage,
      // Reasoning models return their thinking separately from the answer.
      // It is not shown to the user by default, but it is returned so the
      // caller can show it on request.
      reasoning,
      upstream: captured,
      upstreamRequest,
      toolCalls,
    };
  } catch (error) {
    if (error instanceof AiApiError) throw error;

    const status =
      typeof error === "object" && error !== null && "status" in error
        ? Number((error as { status?: number }).status) || 0
        : 0;
    const message =
      typeof error === "object" && error !== null && "message" in error
        ? String((error as { message?: string }).message)
        : "Unknown error";

    throw new AiApiError(message, status, captured, upstreamRequest);
  }
}

type RequestBody = {
  question?: string;
  /**
   * The todos to work with.
   *
   * They can be sent as plain strings, or as objects when the caller wants the
   * tool to filter on the done flag or a creation date.
   */
  todos?: (string | { id?: string; text?: string; done?: boolean; createdAt?: string })[];
  /**
   * The todos the `search_todos` tool searches.
   *
   * It is sent separately from `todos` so the tool can filter on the done
   * flag and the creation date, while the prompt keeps the plain text list.
   */
  toolTodos?: { id?: string; text?: string; done?: boolean; createdAt?: string }[];
  /** "search" biases the answer toward picking matching todos. */
  mode?: "search" | "chat" | "brainstorm";
  /**
   * Whether the model may call the `search_todos` tool.
   *
   * Every mode uses it so the model can look things up instead of relying on
   * a list pasted into the prompt. The chat modes search when the answer
   * depends on which todos exist, and the search mode searches to find the
   * matches it then lists.
   */
  useTools?: boolean;
  /**
   * The names of the tools the browser already knows about.
   *
   * The browser sends the tools it used in the earlier turns of the
   * conversation, so a follow-up question does not have to search for them
   * again. The server does not trust the list — a name that is not in the
   * registry is ignored — but it does use it to skip the discovery round.
   */
  knownTools?: string[];
  /**
   * Earlier turns of the conversation, oldest first.
   *
   * Only the brainstorm mode uses this, so the chat stays coherent across
   * follow-up questions. A turn that carried tool calls keeps them, so the
   * model can see what it searched for and build on it.
   */
  history?: {
    role: "user" | "assistant";
    content: string;
    toolCalls?: { name: string; arguments: string; result: string }[];
  }[];
};

/**
 * Limits on the request payload.
 *
 * The question and the todo list are forwarded to the model, so they are
 * bounded to keep a single request from turning into an unbounded token bill.
 */
const MAX_QUESTION_LENGTH = 500;
const MAX_TODOS = 200;
const MAX_TODO_LENGTH = 200;
/** How many earlier turns are sent back to the model. */
const MAX_HISTORY_TURNS = 20;
/** How long a single history turn may be. */
const MAX_HISTORY_LENGTH = 2000;

/**
 * Shrinks a tool result so it fits into the history budget.
 *
 * A tool result is JSON, and cutting one off by character count would leave
 * invalid JSON in the conversation — a truncated string, an unterminated
 * object. The model would then be reading a corrupt result. So an oversized
 * result is rebuilt instead: the structured part is kept whole and the list of
 * results is trimmed to the todos that fit.
 */
function compactToolResult(result: string, maxLength: number): string {
  if (result.length <= maxLength) return result;

  try {
    const parsed: unknown = JSON.parse(result);
    if (typeof parsed !== "object" || parsed === null) return result;

    const source = parsed as {
      results?: unknown;
      total?: unknown;
      page?: unknown;
      pageSize?: unknown;
      totalPages?: unknown;
      hasMore?: unknown;
      filter?: unknown;
      effectiveQuery?: unknown;
      note?: unknown;
    };

    const results = Array.isArray(source.results) ? source.results : [];

    // The results are dropped from the end until the whole thing fits. The
    // counts stay, so the model still knows how many there were in total.
    const kept = results.slice(0, Math.max(0, results.length - 1));
    const compact = {
      ...source,
      results: kept,
      truncated: results.length - kept.length,
    };

    const serialized = JSON.stringify(compact);

    if (serialized.length <= maxLength) return serialized;

    // Even without any results it is too long, so only the counts are kept.
    const minimal = JSON.stringify({
      total: source.total,
      page: source.page,
      pageSize: source.pageSize,
      totalPages: source.totalPages,
      hasMore: source.hasMore,
      filter: source.filter,
      effectiveQuery: source.effectiveQuery,
      note: source.note,
      truncated: results.length,
    });

    return minimal.length <= maxLength ? minimal : JSON.stringify({ note: "The result was too large to keep." });
  } catch {
    // A result that is not JSON cannot be rebuilt, so it is cut off.
    return result.slice(0, maxLength);
  }
}

/**
 * Normalizes the todos the browser sent into the shape the tool searches.
 *
 * The browser may send plain strings or objects, and it may send more than the
 * limit allows, so every entry is checked and the list is trimmed and
 * truncated before it is used.
 */
function normalizeTodos(
  todos: (string | { id?: string; text?: string; done?: boolean; createdAt?: string })[],
): ToolTodo[] {
  return todos
    .map((todo, index) => {
      if (typeof todo === "string") {
        return { id: `todo-${index}`, text: todo, done: false };
      }

      if (typeof todo === "object" && todo !== null) {
        return {
          id: typeof todo.id === "string" ? todo.id : `todo-${index}`,
          text: typeof todo.text === "string" ? todo.text : "",
          done: todo.done === true,
          ...(typeof todo.createdAt === "string" ? { createdAt: todo.createdAt } : {}),
        };
      }

      return null;
    })
    .filter((todo): todo is ToolTodo => todo !== null && todo.text.length > 0)
    .slice(0, MAX_TODOS)
    .map((todo) => ({ ...todo, text: todo.text.slice(0, MAX_TODO_LENGTH) }));
}

/**
 * Works out which kind of failure an error represents, for the log.
 *
 * `getApiKey` throws with status `0` when the key is missing. A provider that
 * answers with a non-2xx status is an upstream rejection. A provider that
 * answers with 2xx but a reply the route cannot use — a truncated answer, for
 * instance — is an SDK-level failure, not a rejection. Everything else is an
 * SDK failure too, and a connection failure is called out as a timeout so it
 * is easy to tell apart from a rejected request.
 */
function classifyError(error: AiApiError): AiLogErrorKind {
  if (error.status === 0) return "missing_api_key";
  const upstreamStatus = error.upstream?.responseStatus;
  if (upstreamStatus !== undefined && upstreamStatus >= 400) return "upstream_http";
  if (error.name === "APIConnectionTimeoutError" || error.name === "APIConnectionError") {
    return "timeout";
  }
  return "sdk_error";
}

export async function POST(request: Request) {
  const startedAt = new Date();

  // The body is read as text first so the *raw* request can be logged even
  // when it is not valid JSON. `request.json()` would throw on malformed
  // input and lose the evidence.
  const rawRequestBody = await request.text().catch(() => "");

  let body: RequestBody = {};
  let parsedRequestBody: RequestBody | undefined;
  let parseError: unknown;

  try {
    const parsed: unknown = JSON.parse(rawRequestBody);
    // `JSON.parse("null")` succeeds and returns null, so the parsed value has
    // to be checked before it is used as an object.
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("The request body must be a JSON object.");
    }
    parsedRequestBody = parsed as RequestBody;
    body = parsedRequestBody;
  } catch (error) {
    parseError = error;
  }

  if (parseError) {
    const error = "Invalid JSON body.";
    await captureExchange({}, { error }, 400);
    await logExchange({
      rawRequestBody,
      mode: "unknown",
      httpStatus: 400,
      responseBody: { error },
      error: {
        kind: "invalid_json",
        message: `Invalid JSON body. ${
          parseError instanceof Error ? parseError.message : ""
        }`.trim(),
        status: 400,
      },
      startedAt,
      finishedAt: new Date(),
    });
    await logSearchExchange({
      mode: "unknown",
      httpStatus: 400,
      error: {
        kind: "invalid_json",
        message: `Invalid JSON body. ${
          parseError instanceof Error ? parseError.message : ""
        }`.trim(),
        status: 400,
      },
      startedAt,
      finishedAt: new Date(),
    });
    return NextResponse.json({ error }, { status: 400 });
  }

  // The mode is normalized before the validation below, so every log records
  // the mode the route actually used rather than whatever the client sent.
  const mode =
    body.mode === "search" ? "search" : body.mode === "brainstorm" ? "brainstorm" : "chat";

  const question = body.question?.trim();
  if (!question) {
    const error = "A question is required.";
    await captureExchange(
      { mode: body.mode, question, todos: [] },
      { error },
      400,
    );
    await logExchange({
      rawRequestBody,
      parsedRequestBody,
      mode,
      httpStatus: 400,
      responseBody: { error },
      error: { kind: "missing_question", message: error, status: 400 },
      startedAt,
      finishedAt: new Date(),
    });
    await logSearchExchange({
      mode,
      question,
      httpStatus: 400,
      error: { kind: "missing_question", message: error, status: 400 },
      startedAt,
      finishedAt: new Date(),
    });
    return NextResponse.json({ error }, { status: 400 });
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    const error = `The question is too long (max ${MAX_QUESTION_LENGTH} characters).`;
    await captureExchange(
      { mode: body.mode, question, todos: [] },
      { error },
      413,
    );
    await logExchange({
      rawRequestBody,
      parsedRequestBody,
      mode,
      httpStatus: 413,
      responseBody: { error },
      error: { kind: "question_too_long", message: error, status: 413 },
      startedAt,
      finishedAt: new Date(),
    });
    await logSearchExchange({
      mode,
      question,
      httpStatus: 413,
      error: { kind: "question_too_long", message: error, status: 413 },
      startedAt,
      finishedAt: new Date(),
    });
    return NextResponse.json({ error }, { status: 413 });
  }

  // The todos arrive either as plain strings or as objects. Both are
  // normalized into the structured form the tool searches, and the plain
  // text form is kept for the prompt.
  const parsedTodos: ToolTodo[] = normalizeTodos(
    Array.isArray(body.todos) ? body.todos : [],
  );

  // The tool searches its own list, which the browser sends separately so the
  // done flag and the id travel with it. When it is missing the prompt list is
  // used, so the tool still has something to search.
  const toolTodos: ToolTodo[] = Array.isArray(body.toolTodos)
    ? normalizeTodos(body.toolTodos)
    : parsedTodos;

  const todos = parsedTodos.map((todo) => todo.text);

  const list = todos.length ? todos.join(", ") : "the todo list is empty";

  // The tools are offered to every mode that asks for it. The chat modes use
  // them to look things up instead of relying on a list pasted into the
  // prompt, and the search mode uses them to find the matches it then lists.
  //
  // The set of tools is not decided here — it is decided per round by the
  // session, so the model is only ever offered the tools it can actually
  // use. All this flag says is whether tools are available at all.
  const useTools = body.useTools === true;

  // The tools the browser already knows about from earlier in the
  // conversation. They are exposed up front, so a follow-up question does
  // not have to search for them again.
  const knownTools = Array.isArray(body.knownTools)
    ? body.knownTools.filter((name): name is string => typeof name === "string")
    : [];

  const system =
    mode === "search"
      ? useTools
        ? "You are a todo search assistant. Given a search query, reply with the todos that match it, " +
          "one per line and prefixed with a dash. " +
          "Reply with the todo text only, no commentary. If nothing matches, reply with exactly: NO_MATCH. " +
          "Never invent todos that are not in the list. " +
          "Be terse: output only the matching todos, nothing else. " +
          "Use the `search_todos` tool to find the matches — the list is not in your prompt, the tool " +
          "is the only way to see it. Make the query good the first time: put the words you are sure " +
          "about in the query and the alternatives in `anyOf`. The `anyOf` words are alternatives to the " +
          "query, so a todo that matches the query exactly is still found. " +
          "If it returns no matches, call it at most once more with a broader query — but never with " +
          "a query that repeats or narrows the previous one, because a narrower query can only match less. " +
          "Then stop searching and answer: list only the todos the tool returned, one per line, in the " +
          "order it returned them, with no commentary and no numbering. " +
          "If the tool returns nothing, reply with exactly: NO_MATCH."
        : "You are a todo search assistant. Given a list of todos and a search query, reply with the todos " +
          "that best match the query, most relevant first, one per line and prefixed with a dash. " +
          "Reply with the todo text only, no commentary. If nothing matches, reply with exactly: NO_MATCH. " +
          "Never invent todos that are not in the list. " +
          "Be terse: output only the matching todos, nothing else."
      : mode === "brainstorm"
        ? "You are Brainstorm, a helpful assistant with access to the user's todo list. " +
          "Answer any question the user asks. When the question relates to their todos, ground your answer in " +
          "the actual list you were given and refer to the specific todos by their text. " +
          "When the question is general, answer it well and mention the todos only if they are genuinely relevant. " +
          "Never invent todos that are not in the list. " +
          "When a tool proposes a change to the list, the user is asked to confirm it, so never claim " +
          "that you have already added, removed or changed a todo. " +
          "Keep answers under 200 words. Reply in plain text without Markdown formatting."
        : "You are a concise todo-list assistant. Answer using only the todos provided. " +
          "Keep answers under 120 words. If the question is unrelated to the list, say so briefly. " +
          "Reply in plain text without Markdown formatting.";

  // The chat modes are told how to use the tools. Without this the model tends
  // to answer from the prompt list alone and never searches, which defeats the
  // point of having the tools.
  //
  // The instructions are deliberately short. The details of how each tool
  // works live in the tool's own description, which is sent with its schema —
  // so the model already has them, and repeating them here would send the
  // same information twice.
  const toolInstructions = useTools
    ? " You have tools that act on the user's todo list. Call the one that fits; each tool's " +
      "description says what it does and how to use it. " +
      "Base your answer on what the tools return, and name the todos they found. " +
      (mode === "search"
        ? "The search tool is the source of truth for the matches: list the todos it returned and " +
          "nothing else. Pass the user's query as the tool's `query`, and put any words that might " +
          "mean the same thing in the tool's `anyOf` list — the query needs every one of its terms " +
          "to match, so do not put several words in the query itself. " +
          "Search once, then answer with what came back. " +
          "Do not pass a `previousQuery` — every call is a fresh search, not a continuation. "
        : "When the user refers back to an earlier search — with words like \"those\", \"them\" or " +
          "\"of those\" — pass the earlier query as `previousQuery` so the search stays on the same " +
          "topic, and only change what the question adds, such as the done status. ") +
      "If none of the tools you have does what the user asked for, call `search_tools` once with a " +
      "few words describing what they want to do. The matching tool becomes callable on your next " +
      "step, so call it straight away rather than searching again."
    : "";

  const systemWithTool = useTools ? system + toolInstructions : system;

  // The brainstorm mode keeps the earlier turns so follow-up questions still
  // know what "that" or "it" refers to. The other modes are single-turn.
  //
  // A turn that used the search tool is replayed as an assistant turn with
  // its tool calls, followed by the tool results. Without this the model
  // cannot see what it searched for earlier, so a follow-up like "which of
  // those are still open?" loses the topic and searches for everything.
  //
  // The counter makes every replayed tool call id unique across the whole
  // conversation: two different tool turns that share an id would point at the
  // same call, which the API rejects.
  let historyCallId = 0;

  const history: ChatTurn[] =
    mode === "brainstorm" && Array.isArray(body.history)
      ? body.history
          .filter(
            (turn): turn is {
              role: "user" | "assistant";
              content: string;
              toolCalls?: { name: string; arguments: string; result: string }[];
            } =>
              typeof turn === "object" &&
              turn !== null &&
              (turn.role === "user" || turn.role === "assistant") &&
              typeof turn.content === "string" &&
              turn.content.trim().length > 0,
          )
          .slice(-MAX_HISTORY_TURNS)
          .flatMap((turn) => {
            const content = turn.content.slice(0, MAX_HISTORY_LENGTH);

            if (turn.role !== "assistant" || !turn.toolCalls || turn.toolCalls.length === 0) {
              return [{ role: turn.role, content }];
            }

            // The tool calls are replayed in the shape the API expects: the
            // assistant turn that made them, then one tool turn per call.
            const validCalls = turn.toolCalls.filter(
              (call) =>
                typeof call?.name === "string" &&
                typeof call?.arguments === "string" &&
                typeof call?.result === "string",
            );

            if (validCalls.length === 0) {
              return [{ role: turn.role, content }];
            }

            // The call ids have to be unique across the whole conversation.
            // Reusing one id per turn would make two different tool turns
            // point at the same call, which the API rejects.
            const toolCalls = validCalls.map((call) => ({
              id: `call-history-${historyCallId++}`,
              type: "function" as const,
              function: {
                name: call.name,
                arguments: call.arguments.slice(0, MAX_HISTORY_LENGTH),
              },
            }));

            // Each tool turn has to point back at the call it answers, so the
            // ids are matched by position.
            const results: ChatTurn[] = validCalls.map((call, index) => ({
              role: "tool",
              content: compactToolResult(call.result, MAX_HISTORY_LENGTH),
              tool_call_id: toolCalls[index].id,
            }));

            return [
              {
                role: "assistant" as const,
                content,
                tool_calls: toolCalls as OpenAI.Chat.Completions.ChatCompletionMessageToolCall[],
              },
              ...results,
            ];
          })
      : [];

  // The effective request: the todos and the mode as the model will really
  // receive them, after filtering, truncation and normalization.
  const effective = {
    mode,
    question,
    todos,
    useTools,
    history: history.map((turn) => ({ role: turn.role, content: turn.content })),
  };

  const maxTokens =
    mode === "search"
      ? SEARCH_MAX_TOKENS
      : mode === "brainstorm"
        ? BRAINSTORM_MAX_TOKENS
        : DEFAULT_MAX_TOKENS;

  try {
    const result = await createAiCompletion(
      [
        ...history,
        {
          role: "user",
          content:
            mode === "search"
              ? useTools
                ? `Search query: ${question}`
                : `Current todos: ${list}\n\nSearch query: ${question}`
              : `Current todos: ${list}\n\nQuestion: ${question}`,
        },
      ],
      {
        system: systemWithTool,
        maxTokens,
        useTools,
        knownTools,
        mode,
        toolTodos,
        // The done filter is worked out from the question, which is what
        // makes "which of those are still open?" find the open todos. The
        // search bar's query is a keyword search, not a question about the
        // done status, so the filter is not inferred from it there: a search
        // for "pending" would otherwise hide every completed todo that
        // happens to contain the word.
        question: mode === "search" ? undefined : question,
        // The search mode searches once and lists the matches, so its tool
        // rounds are refinements of one query rather than follow-up questions.
        mergeFollowUpQueries: mode !== "search",
      },
    );

    const payload = {
      text: result.text,
      model: result.model,
      usage: result.usage,
      ...(result.reasoning ? { reasoning: result.reasoning } : {}),
      // The tool calls the model made, so the browser can show what it
      // searched for and the log can record it.
      ...(result.toolCalls.length > 0 ? { toolCalls: result.toolCalls } : {}),
    };

    // The capture is awaited so the files are on disk before the reply goes
    // out, but it can never fail the request — `captureExchange` swallows
    // its own errors.
    await captureExchange(effective, payload, 200);

    await logExchange({
      rawRequestBody,
      parsedRequestBody,
      mode,
      httpStatus: 200,
      responseBody: payload,
      upstreamRequest: result.upstreamRequest,
      upstreamRawRequest: result.upstream.requestBody,
      upstreamRawBody: result.upstream.responseBody,
      upstreamParsed: result.upstream.parsed,
      upstreamStatus: result.upstream.responseStatus,
      upstreamRequestId: result.upstream.requestId,
      model: result.model,
      maxTokens,
      startedAt,
      finishedAt: new Date(),
      upstreamDurationMs: result.upstream.durationMs,
    });

    // The search log records what was searched for and what came back. The
    // search mode replies with one todo per line, and the browser narrows
    // the list down to the todos those lines actually match. The same filter
    // is applied here, so the log holds exactly the list the user saw.
    await logSearchExchange({
      mode,
      question,
      todos,
      httpStatus: 200,
      reply: result.text,
      ...(mode === "search"
        ? { matches: matchSearchPicks(readSearchMatches(result.text), todos) }
        : {}),
      ...(result.toolCalls.length > 0
        ? { toolSearches: toToolSearches(result.toolCalls) }
        : {}),
      ...(result.toolCalls.length > 0
        ? { toolDiscoveries: toToolDiscoveries(result.toolCalls) }
        : {}),
      model: result.model,
      maxTokens,
      startedAt,
      finishedAt: new Date(),
      upstreamDurationMs: result.upstream.durationMs,
    });

    return NextResponse.json(payload);
  } catch (error) {
    if (error instanceof AiApiError) {
      // A bad or missing key is the server's problem, not the client's request,
      // so it is reported as an upstream failure rather than a 4xx.
      const status = error.status === 502 || error.status === 401 || error.status === 403 ? 502 : 500;
      await captureExchange(effective, { error: error.message }, status);
      await logExchange({
        rawRequestBody,
        parsedRequestBody,
        mode,
        httpStatus: status,
        responseBody: { error: error.message },
        upstreamRequest: error.upstreamRequest,
        upstreamRawRequest: error.upstream?.requestBody,
        upstreamRawBody: error.upstream?.responseBody,
        upstreamParsed: error.upstream?.parsed,
        upstreamStatus: error.upstream?.responseStatus,
        upstreamRequestId: error.upstream?.requestId,
        model: error.upstreamRequest?.model,
        maxTokens,
        error: {
          kind: classifyError(error),
          message: error.message,
          status,
          name: error.name,
          upstreamStatus: error.upstream?.responseStatus,
          stack: error.stack,
        },
        startedAt,
        finishedAt: new Date(),
        upstreamDurationMs: error.upstream?.durationMs,
      });
      await logSearchExchange({
        mode,
        question,
        todos,
        httpStatus: status,
        error: {
          kind: classifyError(error),
          message: error.message,
          status,
          name: error.name,
        },
        model: error.upstreamRequest?.model,
        maxTokens,
        startedAt,
        finishedAt: new Date(),
        upstreamDurationMs: error.upstream?.durationMs,
      });
      return NextResponse.json({ error: error.message }, { status });
    }
    await captureExchange(effective, { error: "Unexpected error." }, 500);
    await logExchange({
      rawRequestBody,
      parsedRequestBody,
      mode,
      httpStatus: 500,
      responseBody: { error: "Unexpected error." },
      error: {
        kind: "unexpected",
        message: error instanceof Error ? error.message : "Unexpected error.",
        status: 500,
        name: error instanceof Error ? error.name : undefined,
        stack: error instanceof Error ? error.stack : undefined,
      },
      startedAt,
      finishedAt: new Date(),
    });
    await logSearchExchange({
      mode,
      question,
      todos,
      httpStatus: 500,
      error: {
        kind: "unexpected",
        message: error instanceof Error ? error.message : "Unexpected error.",
        status: 500,
        name: error instanceof Error ? error.name : undefined,
      },
      startedAt,
      finishedAt: new Date(),
    });
    return NextResponse.json({ error: "Unexpected error." }, { status: 500 });
  }
}
