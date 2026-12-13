"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiAssistant, AiSearchBar, normalizeTodoText } from "@/components/AiFeatures";
import { applyCompletion, type TodoIntent } from "@/components/aiReply";
import Brainstorm from "@/components/Brainstorm";

// TYpe todo

type Todo = {
  id: string;
  text: string;
  done: boolean;
  /**
   * When the todo was created, as an ISO timestamp.
   *
   * The list is kept in React memory and synced to the shared store on the
   * server, so this travels with the todo to the AI search tool, which
   * filters on it.
   */
  createdAt?: string;
};

type Theme = "dark" | "light";

// Must match the duration of the `item-out` animation in globals.css.
const LEAVE_MS = 220;

// The shared list lives on the server, so the MCP server can search it too.
// The route falls back to the static seed file when it is unreachable.
const TODOS_URL = "/api/todos";
const DATA_URL = "/data.json";

// How long the list waits before it is written back, so a burst of changes
// (marking several todos done, or clearing the completed ones) is one
// request rather than one per todo.
const SAVE_DEBOUNCE_MS = 400;

// The list is held in React memory and synced to the shared store on the
// server. Refreshing the page reloads the list from the store.
export default function TodoApp() {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [aiMatches, setAiMatches] = useState<string[] | null>(null);
  const [theme, setTheme] = useState<Theme>("dark");
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // The latest list, kept in a ref so the save timer always sends fresh data
  // without having to re-subscribe on every change.
  //
  // The ref is assigned during render rather than in an effect, so it is
  // never a commit behind the state. An effect would run after the commit,
  // which means a save fired in between would send the previous list — and a
  // flush on unmount could lose the last change entirely.
  const todosRef = useRef<Todo[]>([]);
  todosRef.current = todos;

  // Whether the initial load has finished. Nothing is written to the store
  // before it has: the write replaces the whole list, so a save that fires
  // while the load is still in flight would store a list that never had the
  // loaded todos in it.
  const loadedRef = useRef(false);

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Writes the list to the shared store. */
  const save = useCallback(() => {
    if (!loadedRef.current) return;

    if (saveTimer.current) clearTimeout(saveTimer.current);

    saveTimer.current = setTimeout(() => {
      void fetch(TODOS_URL, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ todos: todosRef.current }),
      }).catch(() => {
        // The list stays in memory. The next change retries the write.
      });
    }, SAVE_DEBOUNCE_MS);
  }, []);

  // A pending write is flushed on unmount, so a change made just before
  // navigating away is not lost.
  useEffect(() => {
    return () => {
      if (!saveTimer.current) return;
      clearTimeout(saveTimer.current);
      void fetch(TODOS_URL, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ todos: todosRef.current }),
      }).catch(() => {
        // Nothing to do — the page is going away.
      });
    };
  }, []);

  // Load the todos. The shared store is the source of truth; the static seed
  // file is the fallback when the route is unreachable, so the app still
  // works on its own.
  useEffect(() => {
    let cancelled = false;

    const isTodo = (item: unknown): item is Todo =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as Todo).id === "string" &&
      typeof (item as Todo).text === "string" &&
      typeof (item as Todo).done === "boolean";

    const readList = (payload: unknown): Todo[] => {
      const list =
        typeof payload === "object" && payload !== null && Array.isArray((payload as { todos?: unknown }).todos)
          ? ((payload as { todos: unknown }).todos as unknown[])
          : payload;

      if (!Array.isArray(list)) throw new Error("Expected an array of todos");

      return list.filter(isTodo);
    };

    const load = (url: string): Promise<Todo[]> =>
      fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(`Request failed with status ${res.status}`);
          return res.json();
        })
        .then(readList);

    load(TODOS_URL)
      .catch(() => load(DATA_URL))
      .then((loaded) => {
        if (cancelled) return;
        // The seed file carries no dates, so the seeded todos are stamped with
        // the moment they were loaded. That keeps the date filters usable:
        // a todo without a date would be excluded by every date filter, and
        // the model would report that the list is empty.
        const loadedAt = new Date().toISOString();
        const dated = loaded.map((todo) => ({ ...todo, createdAt: todo.createdAt ?? loadedAt }));
        // Merge rather than replace: the add form is usable while the fetch
        // is in flight, and a todo added in that window must survive. A todo
        // already in state wins over a loaded entry with the same id.
        const loadedIds = new Set(dated.map((t) => t.id));
        const merged = [...dated, ...todosRef.current.filter((t) => !loadedIds.has(t.id))];
        todosRef.current = merged;
        setTodos(merged);
        setLoadError(false);
        setLoading(false);
        // The load is the point where the list becomes writable. Until now a
        // save would have replaced the stored list with one that never had
        // the loaded todos in it.
        loadedRef.current = true;
        // The merged list is written back, so a todo added while the load was
        // in flight reaches the store too.
        save();
      })
      .catch(() => {
        if (cancelled) return;
        setTodos([]);
        setLoading(false);
        setLoadError(true);
        // The load failed, so there is nothing to write. The list stays in
        // memory and the next change tries the store again.
        loadedRef.current = true;
      });

    return () => {
      cancelled = true;
    };
  }, [save]);

  const addTodo = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    setTodos((prev) => [
      ...prev,
      { id: crypto.randomUUID(), text: value, done: false, createdAt: new Date().toISOString() },
    ]);
    setText("");
    save();
  };

  const toggleTodo = (id: string) => {
    setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
    save();
  };

  // Mark items as leaving so they can play their exit animation, then remove them.
  const animateOut = (ids: string[]) => {
    if (ids.length === 0) return;
    setLeaving((prev) => new Set([...prev, ...ids]));
    setTimeout(() => {
      setTodos((prev) => prev.filter((t) => !ids.includes(t.id)));
      setLeaving((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      save();
    }, LEAVE_MS);
  };

  const removeTodo = (id: string) => animateOut([id]);

  const clearCompleted = () => animateOut(todos.filter((t) => t.done).map((t) => t.id));

  // Applies a change the AI proposed.
  //
  // The AI cannot change the list itself — it only describes the change, and
  // the user decides, by clicking the card the proposal came with.
  const acceptIntent = (intent: TodoIntent) => {
    if (intent.intent === "create") {
      setTodos((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          text: intent.text,
          done: intent.done,
          createdAt: new Date().toISOString(),
        },
      ]);
      save();

      return;
    }

    // A completion names the todo by its text, because that is what the
    // model saw — or by its id, when the model gave one. `applyCompletion`
    // holds the matching rules.
    setTodos((prev) => applyCompletion(prev, intent));
    save();
  };

  // Dismissing a proposal changes nothing. The card hides itself, so the
  // handler only has to exist.
  const dismissIntent = () => {};

  // Only the visible list is filtered — every todo stays in state, so clearing
  // the search restores it and "Clear completed" still sees the whole list.
  // The plain-text query and the AI search both apply: the AI narrows the
  // list to the todos it picked, and the text query narrows it further.
  const visibleTodos = useMemo(() => {
    let list = todos;

    if (aiMatches) {
      // The model is asked to echo the todo text, but it may add a trailing
      // period or change the spacing. Comparing a normalized form of both
      // sides keeps the match exact — so a reworded todo still does not
      // match — while tolerating that punctuation drift.
      const picked = new Set(aiMatches.map(normalizeTodoText));
      list = list.filter((t) => picked.has(normalizeTodoText(t.text)));
    }

    const needle = query.trim().toLowerCase();
    if (needle) {
      list = list.filter((t) => t.text.toLowerCase().includes(needle));
    }

    return list;
  }, [todos, query, aiMatches]);

  const itemsLeft = todos.filter((t) => !t.done).length;
  const hasCompleted = todos.some((t) => t.done);
  // The filter ignores whitespace-only queries, but the clear button must stay
  // visible while the input holds any text at all — otherwise it disappears
  // as soon as the user types a space.
  const hasQuery = query.length > 0;
  const isSearching = query.trim().length > 0;
  const isAiSearching = aiMatches !== null;

  return (
    <main className="container">
      <AiAssistant
        todos={todos.map((t) => t.text)}
        toolTodos={todos.map((t) => ({
          id: t.id,
          text: t.text,
          done: t.done,
          ...(t.createdAt ? { createdAt: t.createdAt } : {}),
        }))}
        onAcceptIntent={acceptIntent}
        onDismissIntent={dismissIntent}
      />
      <Brainstorm
        todos={todos.map((t) => t.text)}
        toolTodos={todos.map((t) => ({
          id: t.id,
          text: t.text,
          done: t.done,
          ...(t.createdAt ? { createdAt: t.createdAt } : {}),
        }))}
        onAcceptIntent={acceptIntent}
        onDismissIntent={dismissIntent}
      />
      <header className="header">
        <h1>📝 Todo</h1>
        <button
          type="button"
          className="theme-toggle"
          onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
        >
          <span key={theme} className="theme-icon" aria-hidden>
            {theme === "dark" ? "🌙" : "☀️"}
          </span>
        </button>
      </header>

      <AiSearchBar
        todos={todos.map((t) => t.text)}
        toolTodos={todos.map((t) => ({
          id: t.id,
          text: t.text,
          done: t.done,
          ...(t.createdAt ? { createdAt: t.createdAt } : {}),
        }))}
        onResults={setAiMatches}
        onClear={() => setAiMatches(null)}
      />

      <form className="add-form" onSubmit={addTodo}>
        <input
          className="add-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="What needs to be done?"
          aria-label="New todo"
          autoFocus
        />
        <button type="submit" className="add-btn" disabled={!text.trim()}>
          Add
        </button>
      </form>

      <div className="search-wrap">
        <input
          className="search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search todos..."
          aria-label="Search todos"
          type="search"
        />
        {hasQuery && (
          <button
            type="button"
            className="search-clear"
            onClick={() => setQuery("")}
            aria-label="Clear search"
          >
            ×
          </button>
        )}
      </div>

      {loading && <p className="status">Loading todos...</p>}

      {loadError && (
        <p className="status error" role="alert">
          Could not load your todos. Add your own todos below.
        </p>
      )}

      {(isSearching || isAiSearching) && !loading && (
        <p className="status" aria-live="polite">
          {visibleTodos.length} of {todos.length} shown
        </p>
      )}

      {!loading && visibleTodos.length === 0 && !loadError && (
        <p className="status" aria-live="polite">
          {isAiSearching
            ? "The AI found no matching todos."
            : isSearching
              ? "No todos match your search."
              : "No todos yet. Add one above."}
        </p>
      )}

      <ul className="list">
        {visibleTodos.map((todo) => (
          <li
            key={todo.id}
            className={`item${todo.done ? " done" : ""}${leaving.has(todo.id) ? " leaving" : ""}`}
          >
            <label className="item-label">
              <input
                type="checkbox"
                checked={todo.done}
                onChange={() => toggleTodo(todo.id)}
              />
              <span className="item-text">{todo.text}</span>
            </label>
            <button
              type="button"
              className="remove-btn"
              onClick={() => removeTodo(todo.id)}
              aria-label={`Delete "${todo.text}"`}
            >
              ×
            </button>
          </li>
        ))}
      </ul>

      {todos.length > 0 && (
        <footer className="footer">
          <span>
            {itemsLeft} {itemsLeft === 1 ? "item" : "items"} left
          </span>
          <button
            type="button"
            className="clear-btn"
            onClick={clearCompleted}
            disabled={!hasCompleted}
          >
            Clear completed
          </button>
        </footer>
      )}
    </main>
  );
}
