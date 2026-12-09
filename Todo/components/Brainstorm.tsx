"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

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
};

type BrainstormProps = {
  /** Every todo currently in state, as plain text. */
  todos: string[];
};

/**
 * Removes the Markdown emphasis the model adds around names, so the reply
 * renders as plain text instead of showing raw `**` characters.
 */
function stripMarkdown(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
}

/**
 * The shape of a successful reply from the route.
 */
type AiReply = {
  text?: string;
  reasoning?: string;
};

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

  return {
    text: typeof reply.text === "string" ? reply.text : "",
    reasoning: reasoning || undefined,
  };
}

/**
 * The Brainstorm panel.
 *
 * It renders as a full-screen overlay, because the answers are long and a
 * chat transcript needs the room.
 */
export default function Brainstorm({ todos }: BrainstormProps) {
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
      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: prompt,
          todos,
          mode: "brainstorm",
          // The earlier turns are sent back so the model knows what a
          // follow-up question refers to.
          history: turns.map((t) => ({ role: t.role, content: t.content })),
        }),
      });

      if (!response.ok) {
        // The failed question is dropped again, so the user can retype it.
        setTurns(turns);
        setError(await readError(response));
        return;
      }

      const reply = await readReply(response);

      setTurns([
        ...nextTurns,
        {
          role: "assistant",
          content: stripMarkdown(reply.text ?? ""),
          reasoning: reply.reasoning,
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
                <p className="brainstorm-bubble">{turn.content}</p>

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
