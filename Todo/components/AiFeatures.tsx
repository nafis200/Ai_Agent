"use client";

import { FormEvent, useState } from "react";

/**
 * The app's two AI features, in one file.
 *
 * Both talk to the same Route Handler, `app/api/ai/route.ts`, which is the
 * only place in the app that makes a network request. The API key is read
 * from `OPENROUTER_API_KEY` on the server and never reaches the browser.
 */

/**
 * Removes the Markdown emphasis the model adds around names, so the reply
 * renders as plain text instead of showing raw `**` characters.
 */
function stripMarkdown(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
}

/**
 * Normalizes a todo text for the exact comparison against the model's reply.
 *
 * The model is asked to echo the todo text, but it may add a trailing period
 * or collapse the spacing. Collapsing whitespace and dropping trailing
 * punctuation keeps the comparison exact — a reworded todo still does not
 * match — while tolerating that punctuation drift.
 */
export function normalizeTodoText(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?;:,\s]+$/, "")
    .toLowerCase();
}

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
 * Asks the AI (OpenRouter, `nvidia/nemotron-3.5-super-vl:free`) for help with
 * the current todo list.
 */
export function AiAssistant({ todos }: { todos: string[] }) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = question.trim();
    if (!prompt || loading) return;

    setLoading(true);
    setError(null);
    setReply(null);

    try {
      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: prompt, todos, mode: "chat" }),
      });

      if (!response.ok) {
        setError(await readError(response));
        return;
      }

      setReply(stripMarkdown(await readText(response)));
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

      {todos.length > 0 && (
        <p className="ai-context">Context: {todos.length} todo(s) in your list.</p>
      )}
    </aside>
  );
}

type AiSearchBarProps = {
  /** Every todo currently in state, as plain text. */
  todos: string[];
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
 */
export function AiSearchBar({ todos, onResults, onClear }: AiSearchBarProps) {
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
        body: JSON.stringify({ question: prompt, todos, mode: "search" }),
      });

      if (!response.ok) {
        setError(await readError(response));
        return;
      }

      // The Markdown emphasis is stripped before anything else, so that a
      // reply like `**NO_MATCH**` still reads as the sentinel and a reply like
      // `**Buy milk**` still matches the todo text exactly.
      const text = stripMarkdown(await readText(response));

      if (text.trim().toUpperCase() === "NO_MATCH") {
        onResults([]);
        return;
      }

      // The model replies with one todo per line, optionally prefixed with a
      // dash or bullet. Strip the marker and ignore empty lines.
      const matches = text
        .split("\n")
        .map((line) => line.replace(/^[\s\-*•–—]+/, "").trim())
        .filter((line) => line.length > 0);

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
