"use client";

import { useState } from "react";
import type { TodoIntent } from "@/components/aiReply";

/**
 * A card that shows a change the AI proposed to the todo list, and lets the
 * user accept or dismiss it.
 *
 * The app keeps its todos in React memory, with no database behind it, so
 * the AI cannot change the list itself. What it does is describe the change;
 * this card is where the user decides. That is why the change is never
 * applied without a click: the AI proposing "Buy milk" and the user actually
 * having "Buy milk" on their list are two different things.
 */

type TodoActionCardProps = {
  /** The change the AI proposed. */
  intent: TodoIntent;
  /** Called when the user accepts the change. */
  onAccept: (intent: TodoIntent) => void;
  /** Called when the user dismisses the change. */
  onDismiss: (intent: TodoIntent) => void;
};

/**
 * Describes what the change does, in one line.
 */
function describe(intent: TodoIntent): string {
  if (intent.intent === "create") return "Add to your list";

  return intent.done ? "Mark as done" : "Mark as not done";
}

/**
 * The card for one proposed change.
 */
export default function TodoActionCard({
  intent,
  onAccept,
  onDismiss,
}: TodoActionCardProps) {
  // The card is hidden once the user has decided, so it does not sit there
  // asking after it has been answered.
  const [settled, setSettled] = useState(false);

  if (settled) return null;

  return (
    <div className="todo-action" role="group" aria-label="Proposed change to your todo list">
      <div className="todo-action-body">
        <span className="todo-action-icon" aria-hidden>
          {intent.intent === "create" ? "＋" : "✓"}
        </span>

        <div className="todo-action-text">
          <span className="todo-action-title">{describe(intent)}</span>
          <span className="todo-action-detail">{intent.text}</span>

          {(intent.due || intent.category) && (
            <span className="todo-action-meta">
              {[intent.due, intent.category].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
      </div>

      <div className="todo-action-buttons">
        <button
          type="button"
          className="todo-action-accept"
          onClick={() => {
            setSettled(true);
            onAccept(intent);
          }}
        >
          {intent.intent === "create" ? "Add" : "Apply"}
        </button>
        <button
          type="button"
          className="todo-action-dismiss"
          onClick={() => {
            setSettled(true);
            onDismiss(intent);
          }}
          aria-label="Dismiss this proposal"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
