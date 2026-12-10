"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { AiAssistant, AiSearchBar, normalizeTodoText } from "@/components/AiFeatures";
import Brainstorm from "@/components/Brainstorm";

// TYpe todo

type Todo = {
  id: string;
  text: string;
  done: boolean;
  /**
   * When the todo was created, as an ISO timestamp.
   *
   * It is not stored anywhere — the list lives in React memory — but the AI
   * search tool filters on it, so it travels with the todo in the request.
   */
  createdAt?: string;
};

type Theme = "dark" | "light";

// Must match the duration of the `item-out` animation in globals.css.
const LEAVE_MS = 220;

// The seed list lives in `public/data.json` and is fetched on mount. It is a
// static file bundled with the app, so this stays offline and needs no API
// route or backend.
const DATA_URL = "/data.json";

// All state lives in React memory only — no localStorage, no backend.
// Refreshing the page reloads the seed list from `public/data.json`.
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

  // Load the seed todos. A malformed or missing file leaves the list empty
  // rather than breaking the page, and the error is surfaced to the user.
  useEffect(() => {
    let cancelled = false;

    fetch(DATA_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`Request failed with status ${res.status}`);
        return res.json();
      })
      .then((data: unknown) => {
        if (cancelled) return;
        if (!Array.isArray(data)) throw new Error("Expected an array of todos");
        const seeded = data.filter(
          (item): item is Todo =>
            typeof item === "object" &&
            item !== null &&
            typeof (item as Todo).id === "string" &&
            typeof (item as Todo).text === "string" &&
            typeof (item as Todo).done === "boolean",
        );
        // The seed file carries no dates, so the seeded todos are stamped with
        // the moment they were loaded. That keeps the date filters usable:
        // a todo without a date would be excluded by every date filter, and
        // the model would report that the list is empty.
        const loadedAt = new Date().toISOString();
        const dated = seeded.map((todo) => ({ ...todo, createdAt: todo.createdAt ?? loadedAt }));
        // Merge rather than replace: the add form is usable while the fetch
        // is in flight, and a todo added in that window must survive. A todo
        // already in state wins over a seed entry with the same id.
        setTodos((prev) => {
          const prevIds = new Set(prev.map((t) => t.id));
          return [...dated.filter((s) => !prevIds.has(s.id)), ...prev];
        });
        setLoadError(false);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setTodos([]);
        setLoading(false);
        setLoadError(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const addTodo = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    setTodos((prev) => [
      ...prev,
      { id: crypto.randomUUID(), text: value, done: false, createdAt: new Date().toISOString() },
    ]);
    setText("");
  };

  const toggleTodo = (id: string) =>
    setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));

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
    }, LEAVE_MS);
  };

  const removeTodo = (id: string) => animateOut([id]);

  const clearCompleted = () => animateOut(todos.filter((t) => t.done).map((t) => t.id));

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
      <AiAssistant todos={todos.map((t) => t.text)} />
      <Brainstorm
        todos={todos.map((t) => t.text)}
        toolTodos={todos.map((t) => ({
          id: t.id,
          text: t.text,
          done: t.done,
          ...(t.createdAt ? { createdAt: t.createdAt } : {}),
        }))}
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
          Could not load todos from data.json. Add your own todos below.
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
