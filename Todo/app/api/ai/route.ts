import { NextResponse } from "next/server";
import OpenAI from "openai";
import { captureExchange } from "./capture";
import { logExchange, type AiLogErrorKind } from "./log";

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
  messages: AiMessage[];
  max_tokens: number;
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
 * Sends a request to the Chat Completions API and returns the assistant's reply.
 *
 * The system prompt is sent as a leading `system` message, which is how the
 * Chat Completions API expects guidance to be delivered.
 *
 * The raw upstream exchange is returned alongside the reply, and is attached to
 * every error that is thrown, so the caller can log the whole call whether it
 * succeeded or failed.
 */
async function createAiCompletion(
  chatMessages: AiMessage[],
  options: {
    model?: AiModel;
    maxTokens?: number;
    system?: string;
  } = {},
): Promise<AiCompletion & { upstream: UpstreamCapture; upstreamRequest: UpstreamRequestPayload }> {
  const { model = DEFAULT_MODEL, maxTokens = DEFAULT_MAX_TOKENS, system } = options;

  // The system prompt goes first in `messages`, which is how the Chat
  // Completions API expects guidance to be delivered. It must NOT also be
  // repeated in the user turn: that would send the prompt twice and weaken the
  // strict output contracts (such as "reply with exactly: NO_MATCH") the search
  // mode relies on.
  const messages: AiMessage[] = [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    ...chatMessages.filter((m) => m.role !== "system"),
  ];

  const captured: UpstreamCapture = {};
  const upstreamRequest: UpstreamRequestPayload = { model, messages, max_tokens: maxTokens };

  try {
    // The client is built inside the `try` so that a missing API key — which
    // `getApiKey` throws — is turned into an error that carries the capture
    // and can be logged.
    const client = createClient(getApiKey(), captured);

    const response = await client.chat.completions.create({
      model,
      messages,
      max_tokens: maxTokens,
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

    if (!choice || choice.finish_reason !== "stop") {
      throw new AiApiError(
        `The model did not complete the request (finish_reason: ${choice?.finish_reason ?? "none"}).`,
        502,
        captured,
        upstreamRequest,
      );
    }

    const text = (choice.message.content ?? "").trim();

    // A completed response with no text is not a usable answer either.
    if (!text) {
      throw new AiApiError("The model returned an empty reply.", 502, captured, upstreamRequest);
    }

    return {
      text,
      model: response.model ?? model,
      finishReason: "stop",
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
      },
      // Reasoning models return their thinking separately from the answer.
      // It is not shown to the user by default, but it is returned so the
      // caller can show it on request.
      reasoning: readReasoning(choice.message),
      upstream: captured,
      upstreamRequest,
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
  todos?: string[];
  /** "search" biases the answer toward picking matching todos. */
  mode?: "search" | "chat" | "brainstorm";
  /**
   * Earlier turns of the conversation, oldest first.
   *
   * Only the brainstorm mode uses this, so the chat stays coherent across
   * follow-up questions.
   */
  history?: { role: "user" | "assistant"; content: string }[];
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
      { mode: body.mode, question, todos: body.todos },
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
    return NextResponse.json({ error }, { status: 400 });
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    const error = `The question is too long (max ${MAX_QUESTION_LENGTH} characters).`;
    await captureExchange(
      { mode: body.mode, question, todos: body.todos },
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
    return NextResponse.json({ error }, { status: 413 });
  }

  const todos = Array.isArray(body.todos)
    ? body.todos
        .filter((t): t is string => typeof t === "string")
        .slice(0, MAX_TODOS)
        .map((t) => t.slice(0, MAX_TODO_LENGTH))
    : [];

  const list = todos.length ? todos.join(", ") : "the todo list is empty";

  const system =
    mode === "search"
      ? "You are a todo search assistant. Given a list of todos and a search query, reply with the todos " +
        "that best match the query, most relevant first, one per line and prefixed with a dash. " +
        "Reply with the todo text only, no commentary. If nothing matches, reply with exactly: NO_MATCH. " +
        "Never invent todos that are not in the list. " +
        "Be terse: output only the matching todos, nothing else."
      : mode === "brainstorm"
        ? "You are Brainstorm, a helpful assistant with access to the user's todo list. " +
          "Answer any question the user asks. When the question relates to their todos, ground your answer in " +
          "the actual list you were given and refer to the specific todos by their text. " +
          "When the question is general, answer it well and mention the todos only if they are genuinely relevant. " +
          "Never invent todos that are not in the list, and never claim to have added, removed or changed a todo — " +
          "you can only read the list. " +
          "Keep answers under 200 words. Reply in plain text without Markdown formatting."
        : "You are a concise todo-list assistant. Answer using only the todos provided. " +
          "Keep answers under 120 words. If the question is unrelated to the list, say so briefly. " +
          "Reply in plain text without Markdown formatting.";

  // The brainstorm mode keeps the earlier turns so follow-up questions still
  // know what "that" or "it" refers to. The other modes are single-turn.
  const history: AiMessage[] =
    mode === "brainstorm" && Array.isArray(body.history)
      ? body.history
          .filter(
            (turn): turn is { role: "user" | "assistant"; content: string } =>
              typeof turn === "object" &&
              turn !== null &&
              (turn.role === "user" || turn.role === "assistant") &&
              typeof turn.content === "string" &&
              turn.content.trim().length > 0,
          )
          .slice(-MAX_HISTORY_TURNS)
          .map((turn) => ({
            role: turn.role,
            content: turn.content.slice(0, MAX_HISTORY_LENGTH),
          }))
      : [];

  // The effective request: the todos and the mode as the model will really
  // receive them, after filtering, truncation and normalization.
  const effective = {
    mode,
    question,
    todos,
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
              ? `Current todos: ${list}\n\nSearch query: ${question}`
              : `Current todos: ${list}\n\nQuestion: ${question}`,
        },
      ],
      { system, maxTokens },
    );

    const payload = {
      text: result.text,
      model: result.model,
      usage: result.usage,
      ...(result.reasoning ? { reasoning: result.reasoning } : {}),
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
    return NextResponse.json({ error: "Unexpected error." }, { status: 500 });
  }
}
