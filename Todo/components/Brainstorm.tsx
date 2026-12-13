"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  readToolIntents,
  stripMarkdown,
  type AiToolCall,
  type TodoIntent,
  type ToolTodo,
} from "@/components/aiReply";
import TodoActionCard from "@/components/TodoActionCard";

/**
 * Brainstorm — a chat panel that answers any question using the todo list as
 * context.
 *
 * Unlike `AiAssistant`, which only answers questions about the todos,
 * Brainstorm takes any question at all: it grounds the answer in the todo list
 * when the question is about it, and answers normally when it is not. Earlier
 * turns are sent back to the model so follow-up questions keep their context.
 *
 * It talks to the same Route Handler as the other AI features,
 * `app/api/ai/route.ts`, with `mode: "brainstorm"`.
 */

/** A single turn in the conversation. */
type Turn = {
  role: "user" | "assistant";
  content: string;
  /** The model's reasoning, shown only when the user asks for it. */
  reasoning?: string;
  /** The tools the model called while producing this turn. */
  toolCalls?: AiToolCall[];
  /**
   * The changes the AI proposed to the todo list.
   *
   * The app keeps its todos in React memory, so the AI cannot change the
   * list itself — it proposes a change and the user accepts or dismisses it.
   */
  intents?: TodoIntent[];
};

type BrainstormProps = {
  /** Every todo currently in state, as plain text. */
  todos: string[];
  /**
   * The todos with their ids and done flags, so the search tool can filter on
   * them.
   */
  toolTodos?: ToolTodo[];
  /**
   * Called when the user accepts a change the AI proposed.
   */
  onAcceptIntent?: (intent: TodoIntent) => void;
  /**
   * Called when the user dismisses a change the AI proposed.
   */
  onDismissIntent?: (intent: TodoIntent) => void;
};

/**
 * The shape of a successful reply from the route.
 */
type AiReply = {
  text?: string;
  reasoning?: string;
  toolCalls?: AiToolCall[];
};

/**
 * Describes a tool call in one line, for the transcript.
 *
 * The query the model searched for is shown, because that is the part that
 * tells the user what the AI actually looked up. The arguments are JSON, so
 * they are parsed rather than shown raw.
 *
 * The tool's name is the fallback, because the registry holds many tools and
 * not every one of them has a query to show.
 */
function describeToolCall(call: AiToolCall): string {
  let query = "";

  try {
    const parsed: unknown = JSON.parse(call.arguments);
    if (typeof parsed === "object" && parsed !== null) {
      const value = (parsed as { query?: unknown }).query;
      if (typeof value === "string") query = value;
    }
  } catch {
    // Malformed arguments simply mean there is no query to show.
  }

  if (call.name === "search_tools") {
    return query ? `Looked for a tool for "${query}"` : "Looked for a tool";
  }

  if (call.name === "search_todos") {
    return query ? `Searched todos for "${query}"` : "Searched todos";
  }

  if (call.name === "todos_create") {
    return "Proposed a new todo";
  }

  if (call.name === "todos_complete") {
    return "Proposed completing a todo";
  }

  return `Used ${call.name}`;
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

/**
 * Reads the reply out of a successful response.
 *
 * The body is read exactly once: a `Response` can only be consumed one time,
 * so asking for the text and the reasoning separately would fail for the
 * second field.
 */
async function readReply(response: Response): Promise<AiReply> {
  const data: unknown = await response.json();

  if (typeof data !== "object" || data === null) return {};

  const reply = data as AiReply;
  const reasoning = typeof reply.reasoning === "string" ? reply.reasoning.trim() : "";

  // The tool calls are read defensively: the route only sends them when the
  // model actually called a tool, and only well-formed ones.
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
    reasoning: reasoning || undefined,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

/**
 * The Brainstorm panel.
 *
 * It renders as a full-screen overlay, because the answers are long and a
 * chat transcript needs the room.
 */
export default function Brainstorm({
  todos,
  toolTodos = [],
  onAcceptIntent,
  onDismissIntent,
}: BrainstormProps) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The transcript is scrolled to the newest message as it arrives.
  const transcriptRef = useRef<HTMLDivElement>(null);

  // The overlay is rendered into `document.body` through a portal. It cannot
  // stay inside the app's container: the container has a `transform`
  // animation, and a transformed ancestor becomes the containing block for
  // `position: fixed`, which would size the overlay to the whole page
  // instead of the viewport.
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const node = transcriptRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [turns, loading]);

  // Escape closes the overlay.
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = question.trim();
    if (!prompt || loading) return;

    setLoading(true);
    setError(null);
    setQuestion("");

    // The new question is added to the transcript immediately so it shows up
    // while the model is thinking.
    const nextTurns: Turn[] = [...turns, { role: "user", content: prompt }];
    setTurns(nextTurns);

    try {
      // The tools the model used earlier in the conversation are sent back,
      // so a follow-up question does not have to search for them again. The
      // server checks every name against the registry, so this is a hint and
      // not a way to reach a tool that does not exist.
      const knownTools = [
        ...new Set(
          turns.flatMap((t) => (t.toolCalls ?? []).map((call) => call.name)),
        ),
      ];

      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: prompt,
          todos,
          mode: "brainstorm",
          // The model searches the list with the `search_todos` tool instead
          // of relying on the list pasted into the prompt.
          useTools: true,
          // The tool searches the structured list, so the done flag and the id
          // travel with it.
          toolTodos,
          knownTools,
          // The earlier turns are sent back so the model knows what a
          // follow-up question refers to. The tool calls travel with them, so
          // a follow-up like "which of those are still open?" keeps the topic
          // of the earlier search instead of searching for everything.
          history: turns.map((t) => ({
            role: t.role,
            content: t.content,
            ...(t.toolCalls && t.toolCalls.length > 0 ? { toolCalls: t.toolCalls } : {}),
          })),
        }),
      });

      if (!response.ok) {
        // The failed question is dropped again, so the user can retype it.
        setTurns(turns);
        setError(await readError(response));
        return;
      }

      const reply = await readReply(response);
      const intents = readToolIntents(reply.toolCalls);

      setTurns([
        ...nextTurns,
        {
          role: "assistant",
          content: stripMarkdown(reply.text ?? ""),
          reasoning: reply.reasoning,
          toolCalls: reply.toolCalls,
          ...(intents.length > 0 ? { intents } : {}),
        },
      ]);
    } catch {
      setTurns(turns);
      setError("Could not reach the AI service.");
    } finally {
      setLoading(false);
    }
  };

  const clear = () => {
    setTurns([]);
    setError(null);
  };

  const overlay = (
    <div className="brainstorm-overlay" role="dialog" aria-modal="true" aria-label="Brainstorm">
          <header className="brainstorm-header">
            <span className="brainstorm-title">💡 Brainstorm</span>

            <div className="brainstorm-actions">
              {turns.length > 0 && (
                <button
                  type="button"
                  className="brainstorm-clear"
                  onClick={clear}
                  aria-label="Clear the conversation"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                className="brainstorm-close"
                onClick={() => setOpen(false)}
                aria-label="Close Brainstorm"
              >
                ×
              </button>
            </div>
          </header>

          <div className="brainstorm-transcript" ref={transcriptRef} aria-live="polite">
            {turns.length === 0 && (
              <p className="brainstorm-empty">
                Ask me anything. I can see your {todos.length} todo
                {todos.length === 1 ? "" : "s"}, so I can answer with them in mind.
              </p>
            )}

            {turns.map((turn, i) => (
              <div key={i} className={`brainstorm-turn ${turn.role}`}>
                {turn.toolCalls && turn.toolCalls.length > 0 && (
                  <ul className="brainstorm-tools">
                    {turn.toolCalls.map((call, j) => (
                      <li key={j} className="brainstorm-tool">
                        <span aria-hidden>🔎</span> {describeToolCall(call)}
                      </li>
                    ))}
                  </ul>
                )}

                <p className="brainstorm-bubble">{turn.content}</p>

                {turn.intents && turn.intents.length > 0 && (
                  <div className="brainstorm-intents">
                    {turn.intents.map((intent, j) => (
                      <TodoActionCard
                        key={j}
                        intent={intent}
                        onAccept={(accepted) => onAcceptIntent?.(accepted)}
                        onDismiss={(dismissed) => onDismissIntent?.(dismissed)}
                      />
                    ))}
                  </div>
                )}

                {turn.reasoning && (
                  <details className="brainstorm-reasoning">
                    <summary>Show the AI&apos;s thinking</summary>
                    <p>{turn.reasoning}</p>
                  </details>
                )}
              </div>
            ))}

            {loading && <p className="brainstorm-thinking">Thinking...</p>}

            {error && (
              <p className="status error" role="alert">
                {error}
              </p>
            )}
          </div>

          <form className="brainstorm-form" onSubmit={ask}>
            <input
              className="brainstorm-input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask anything about your todos..."
              aria-label="Your question"
              autoFocus
            />
            <button type="submit" className="brainstorm-send" disabled={loading || !question.trim()}>
              {loading ? "..." : "Send"}
            </button>
          </form>
    </div>
  );

  return (
    <>
      <button
        type="button"
        className="brainstorm-launcher"
        onClick={() => setOpen(true)}
        aria-label="Open Brainstorm"
        title="Brainstorm with AI"
      >
        💡
      </button>

      {open && mounted && createPortal(overlay, document.body)}
    </>
  );
}
