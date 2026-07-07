/**
 * Minimal terminal find bar (M1): a Ctrl+F overlay with a query input,
 * next/prev/close buttons. Enter = next, Shift+Enter = prev, Escape = close.
 * Colors come from the theme CSS custom properties; the full cmux-look find
 * bar ships with the M2 chrome.
 */
import { useEffect, useRef } from "react";

export interface FindBarProps {
  onQuery: (query: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export function FindBar({ onQuery, onNext, onPrev, onClose }: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="find-bar" data-testid="find-bar">
      <input
        ref={inputRef}
        className="find-input"
        type="text"
        placeholder="Find"
        spellCheck={false}
        onChange={(e) => onQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
      />
      <button type="button" className="find-btn" title="Previous match" onClick={onPrev}>
        ↑
      </button>
      <button type="button" className="find-btn" title="Next match" onClick={onNext}>
        ↓
      </button>
      <button type="button" className="find-btn find-close" title="Close" onClick={onClose}>
        ✕
      </button>
    </div>
  );
}
