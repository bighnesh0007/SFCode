"use client";

import { useEffect, useState } from "react";

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "⌘ K", label: "Open search" },
  { keys: "?", label: "Show this help" },
  { keys: "G then H", label: "Go to Home" },
  { keys: "G then P", label: "Go to Problems" },
  { keys: "G then L", label: "Go to Leaderboard" },
  { keys: "G then C", label: "Go to Contests" },
  { keys: "G then S", label: "Go to Store" },
  { keys: "G then B", label: "Go to Blog" },
  { keys: "Esc", label: "Close any overlay" },
];

/**
 * Global keyboard shortcuts overlay, opened with `?`.
 * Also registers go-to shortcuts (g then h/p/l/c/s/b).
 *
 * Skips activation when the user is typing in an input, textarea, or
 * contenteditable element so shortcuts never swallow keystrokes.
 */
export function KeyboardShortcuts() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let gPressed = false;
    let gTimer: ReturnType<typeof setTimeout> | null = null;

    const isTyping = () => {
      const el = document.activeElement;
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el as HTMLElement).isContentEditable;
    };

    const onKey = (e: KeyboardEvent) => {
      if (isTyping()) return;

      // ? (Shift+/ on US layout, or standalone ?)
      if (e.key === "?" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setOpen((o) => !o);
        return;
      }

      if (e.key === "Escape") {
        setOpen(false);
        return;
      }

      // Two-stroke: g then letter
      if (e.key === "g" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        gPressed = true;
        if (gTimer) clearTimeout(gTimer);
        gTimer = setTimeout(() => { gPressed = false; }, 800);
        return;
      }

      if (gPressed) {
        gPressed = false;
        if (gTimer) clearTimeout(gTimer);
        const dest: Record<string, string> = {
          h: "/",
          p: "/problems",
          l: "/leaderboard",
          c: "/contests",
          s: "/store",
          b: "/blog",
          r: "/roadmap",
        };
        const target = dest[e.key];
        if (target) {
          e.preventDefault();
          // Use native navigation to stay compatible with any router version.
          window.location.assign(target);
        }
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (gTimer) clearTimeout(gTimer);
    };
  }, []);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 px-4" onClick={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="w-full max-w-sm overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="text-sm font-semibold">Keyboard shortcuts</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            aria-label="Close"
          >
            <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        <ul className="divide-y px-4 py-1">
          {SHORTCUTS.map((s) => (
            <li key={s.keys} className="flex items-center justify-between py-2.5 text-sm">
              <span className="text-muted-foreground">{s.label}</span>
              <kbd className="ml-3 shrink-0 rounded border bg-muted/60 px-2 py-0.5 font-mono text-xs">{s.keys}</kbd>
            </li>
          ))}
        </ul>
        <div className="border-t px-4 py-2.5 text-center text-xs text-muted-foreground">
          Press <kbd className="rounded border bg-muted/60 px-1 py-0.5 font-mono text-[10px]">?</kbd> any time to toggle this
        </div>
      </div>
    </div>
  );
}
