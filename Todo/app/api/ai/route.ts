import { NextResponse } from "next/server";
import OpenAI from "openai";
import { captureExchange } from "./capture";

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

  constructor(message: string, status: number) {
    super(message);
    this.name = "AiApiError";
    this.status = status;
  }
}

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
 * Builds the OpenRouter client.
 *
 * The SDK defaults to a 10-minute timeout with 2 retries, which would pin a
 * server slot for a long time on a slow upstream. A short timeout and a single
 * retry keep a stalled request from holding the route open.
 */
function createClient(apiKey: string = getApiKey()): OpenAI {
  return new OpenAI({ apiKey, baseURL: BASE_URL, timeout: 30_000, maxRetries: 1 });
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
 */
async function createAiCompletion(
  chatMessages: AiMessage[],
  options: {
    model?: AiModel;
    maxTokens?: number;
    system?: string;
  } = {},
): Promise<AiCompletion> {
  const { model = DEFAULT_MODEL, maxTokens = DEFAULT_MAX_TOKENS, system } = options;
  const client = createClient();

  // The system prompt goes first in `messages`, which is how the Chat
  // Completions API expects guidance to be delivered. It must NOT also be
  // repeated in the user turn: that would send the prompt twice and weaken the
  // strict output contracts (such as "reply with exactly: NO_MATCH") the search
  // mode relies on.
  const messages: AiMessage[] = [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    ...chatMessages.filter((m) => m.role !== "system"),
  ];

  try {
    const response = await client.chat.completions.create({
      model,
      messages,
      max_tokens: maxTokens,
    });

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
      );
    }

    if (!choice || choice.finish_reason !== "stop") {
      throw new AiApiError(
        `The model did not complete the request (finish_reason: ${choice?.finish_reason ?? "none"}).`,
        502,
      );
    }

    const text = (choice.message.content ?? "").trim();

    // A completed response with no text is not a usable answer either.
    if (!text) {
      throw new AiApiError("The model returned an empty reply.", 502);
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

    throw new AiApiError(message, status);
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

export async function POST(request: Request) {
  let body: RequestBody;

  try {
    body = (await request.json()) as RequestBody;
  } catch {
    await captureExchange({}, { error: "Invalid JSON body." }, 400);
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const question = body.question?.trim();
  if (!question) {
    await captureExchange(
      { mode: body.mode, question, todos: body.todos },
      { error: "A question is required." },
      400,
    );
    return NextResponse.json({ error: "A question is required." }, { status: 400 });
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    const error = `The question is too long (max ${MAX_QUESTION_LENGTH} characters).`;
    await captureExchange(
      { mode: body.mode, question, todos: body.todos },
      { error },
      413,
    );
    return NextResponse.json({ error }, { status: 413 });
  }

  const todos = Array.isArray(body.todos)
    ? body.todos
        .filter((t): t is string => typeof t === "string")
        .slice(0, MAX_TODOS)
        .map((t) => t.slice(0, MAX_TODO_LENGTH))
    : [];
  const mode =
    body.mode === "search" ? "search" : body.mode === "brainstorm" ? "brainstorm" : "chat";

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
      {
        system,
        maxTokens:
          mode === "search"
            ? SEARCH_MAX_TOKENS
            : mode === "brainstorm"
              ? BRAINSTORM_MAX_TOKENS
              : DEFAULT_MAX_TOKENS,
      },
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

    return NextResponse.json(payload);
  } catch (error) {
    if (error instanceof AiApiError) {
      // A bad or missing key is the server's problem, not the client's request,
      // so it is reported as an upstream failure rather than a 4xx.
      const status = error.status === 502 || error.status === 401 || error.status === 403 ? 502 : 500;
      await captureExchange(effective, { error: error.message }, status);
      return NextResponse.json({ error: error.message }, { status });
    }
    await captureExchange(effective, { error: "Unexpected error." }, 500);
    return NextResponse.json({ error: "Unexpected error." }, { status: 500 });
  }
}
