"use client";

import { FormEvent, useState } from "react";
import {
  readSearchMatches,
  readToolIntents,
  stripMarkdown,
  type AiToolCall,
  type TodoIntent,
  type ToolTodo,
} from "@/components/aiReply";
import TodoActionCard from "@/components/TodoActionCard";

/**
 * The app's two AI features, in one file.
 *
 * Both talk to the same Route Handler, `app/api/ai/route.ts`, which is the
 * only place in the app that makes a network request. The API key is read
 * from `OPENROUTER_API_KEY` on the server and never reaches the browser.
 */
// `normalizeTodoText` lives in `aiReply.ts`, where the server can reach it as
// well. It is re-exported here because `TodoApp` has always imported it from
// this file.

export { normalizeTodoText } from "@/components/aiReply";

/**
 * Reads the error message out of a failed response.
 *
 * The route always answers with `{ error: string }` on failure, but a network
 * hiccup can produce a body that is not JSON at all, so the shape is checked
 * before it is trusted.
 */

async function readError(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (typeof data === "object" && data !== null && "error" in data) {
      const message = String((data as { error?: string }).error);
      if (message) return message;
    }
  } catch {
    // The body was not JSON — fall through to the generic message.
  }
  return `Request failed with status ${response.status}`;
}

/** Reads the reply text out of a successful response. */

async function readText(response: Response): Promise<string> {
  const data: unknown = await response.json();
  if (typeof data === "object" && data !== null && "text" in data) {
    return String((data as { text?: string }).text);
  }
  return "";
}

/**
 * Reads the reply of a successful response, along with any tool calls.
 *
 * The body is read exactly once: a `Response` can only be consumed one time,
 * so asking for the text and the tool calls separately would fail for the
 * second field.
 */

async function readReply(response: Response): Promise<{
  text: string;
  toolCalls: AiToolCall[];
}> {
  const data: unknown = await response.json();

  if (typeof data !== "object" || data === null) return { text: "", toolCalls: [] };

  const reply = data as { text?: unknown; toolCalls?: unknown };

  const toolCalls: AiToolCall[] = Array.isArray(reply.toolCalls)
    ? reply.toolCalls.filter(
        (call): call is AiToolCall =>
          typeof call === "object" &&
          call !== null &&
          typeof call.name === "string" &&
          typeof call.arguments === "string" &&
          typeof call.result === "string",
      )
    : [];

  return {
    text: typeof reply.text === "string" ? reply.text : "",
    toolCalls,
  };
}

type AiAssistantProps = {
  /** Every todo currently in state, as plain text. */
  todos: string[];
  /**
   * The todos with their ids and done flags, so the search tool can filter on
   * them.
   */
  toolTodos?: ToolTodo[];
  /** Called when the user accepts a change the AI proposed. */
  onAcceptIntent?: (intent: TodoIntent) => void;
  /** Called when the user dismisses a change the AI proposed. */
  onDismissIntent?: (intent: TodoIntent) => void;
};

/**
 * Asks the AI (OpenRouter, `nvidia/nemotron-3.5-super-vl:free`) for help with
 * the current todo list.
 */
export function AiAssistant({
  todos,
  toolTodos = [],
  onAcceptIntent,
  onDismissIntent,
}: AiAssistantProps) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [intents, setIntents] = useState<TodoIntent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = question.trim();
    if (!prompt || loading) return;

    setLoading(true);
    setError(null);
    setReply(null);
    setIntents([]);

    try {
      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: prompt,
          todos,
          mode: "chat",
          // The model searches the list with the `search_todos` tool instead
          // of relying on the list pasted into the prompt.
          useTools: true,
          toolTodos,
        }),
      });

      if (!response.ok) {
        setError(await readError(response));
        return;
      }

      const result = await readReply(response);

      setReply(stripMarkdown(result.text));
      setIntents(readToolIntents(result.toolCalls));
    } catch {
      setError("Could not reach the AI service.");
    } finally {
      setLoading(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        className="ai-launcher"
        onClick={() => setOpen(true)}
        aria-label="Ask the AI assistant"
        title="Ask the AI assistant"
      >
        ✨
      </button>
    );
  }

  return (
    <aside className="ai" aria-label="AI assistant">
      <div className="ai-header">
        <span className="ai-title">✨ AI assistant</span>
        <button
          type="button"
          className="ai-close"
          onClick={() => setOpen(false)}
          aria-label="Close AI assistant"
        >
          ×
        </button>
      </div>

      <form className="ai-form" onSubmit={ask}>
        <input
          className="feedback-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about my todos..."
          aria-label="Your question"
        />
        <button type="submit" className="feedback-send" disabled={loading || !question.trim()}>
          {loading ? "Thinking..." : "Ask"}
        </button>
      </form>

      {loading && <p className="status">Waiting for the AI...</p>}

      {error && (
        <p className="status error" role="alert">
          {error}
        </p>
      )}

      {reply && (
        <p className="ai-reply" aria-live="polite">
          {reply}
        </p>
      )}

      {intents.length > 0 && (
        <div className="ai-actions">
          {intents.map((intent, i) => (
            <TodoActionCard
              key={i}
              intent={intent}
              onAccept={(accepted) => onAcceptIntent?.(accepted)}
              onDismiss={(dismissed) => onDismissIntent?.(dismissed)}
            />
          ))}
        </div>
      )}

      {todos.length > 0 && (
        <p className="ai-context">Context: {todos.length} todo(s) in your list.</p>
      )}
    </aside>
  );
}

type AiSearchBarProps = {
  /** Every todo currently in state, as plain text. */
  todos: string[];
  /**
   * The todos with their ids and done flags, so the search tool can filter on
   * them.
   */
  toolTodos?: ToolTodo[];
  /** Called with the todo texts the model picked as relevant. */
  onResults: (matches: string[]) => void;
  /** Called when the user clears the bar, to restore the full list. */
  onClear: () => void;
};

/**
 * A search bar that ranks the todo list with the AI instead of a plain
 * substring match.
 *
 * The query is sent to `/api/ai`, which asks the model to pick the todos that
 * best match and reply with one per line. The returned lines are then used to
 * narrow the visible list, so the AI decides relevance while the app still
 * owns what is shown.
 *
 * The model finds the matches with the `search_todos` tool rather than by
 * reading a list pasted into the prompt, so the search runs against the
 * structured todos — with their ids and done flags — and the same rich query
 * syntax the chat features use.
 */

export function AiSearchBar({ todos, toolTodos = [], onResults, onClear }: AiSearchBarProps) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setQuery("");
    setError(null);
    onClear();
  };

  const search = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = query.trim();
    if (!prompt || loading) return;

    setLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: prompt,
          todos,
          mode: "search",
          // The model searches the list with the `search_todos` tool instead
          // of relying on the list pasted into the prompt.
          useTools: true,
          // The tool searches the structured list, so the done flag and the id
          // travel with it.
          toolTodos,
        }),
      });

      if (!response.ok) {
        setError(await readError(response));
        return;
      }

      // The reply is split the same way the server splits it for the search
      // log, so the log records exactly the list the user sees.
      const matches = readSearchMatches(await readText(response));

      onResults(matches);
    } catch {
      setError("Could not reach the AI service.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ai-search">
      <form className="ai-search-form" onSubmit={search}>
        <span className="ai-search-icon" aria-hidden>
          🔮
        </span>
        <input
          className="ai-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Ask AI to search your todos..."
          aria-label="AI todo search"
          type="search"
        />
        {query.length > 0 && (
          <button
            type="button"
            className="ai-search-clear"
            onClick={reset}
            aria-label="Clear AI search"
          >
            ×
          </button>
        )}
        <button type="submit" className="ai-search-btn" disabled={loading || !query.trim()}>
          {loading ? "Searching..." : "Search"}
        </button>
      </form>

      {error && (
        <p className="status error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
