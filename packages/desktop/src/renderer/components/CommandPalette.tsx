import { Icon } from './Icon.js';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  hint?: string;
  keywords?: string;
  disabled?: boolean;
  /** Hidden when the search box is empty; surfaced when the user starts typing. */
  searchOnly?: boolean;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  commands: PaletteCommand[];
  /** Optional dynamic fallback commands shown when no indexed command matches `query`. */
  fallbackCommands?: (query: string) => PaletteCommand[];
  onClose: () => void;
}

/** True when `a` and `b` differ by at most 1 edit (insert, delete, substitute, or adjacent swap). */
function isEditDistanceAtMostOne(a: string, b: string): boolean {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > 1) return false;
  if (a === b) return true;
  if (lenA === lenB) {
    let diffs: number[] = [];
    for (let i = 0; i < lenA; i += 1) {
      if (a[i] !== b[i]) {
        diffs.push(i);
        if (diffs.length > 2) return false;
      }
    }
    if (diffs.length === 1) return true;
    if (diffs.length === 2) {
      const [i, j] = diffs;
      return j === i + 1 && a[i] === b[j] && a[j] === b[i];
    }
    return false;
  }
  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else if (skipped) {
      return false;
    } else {
      skipped = true;
      j += 1;
    }
  }
  return true;
}

/**
 * Rank commands against a free-text query. Every whitespace-separated term must
 * match the label, group, keywords, or hint; label-prefix matches sort first.
 * Falls back to 1-edit typo matching when exact matching finds nothing.
 */
export function filterPaletteCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return commands.filter((c) => !c.searchOnly);
  const scored: Array<{ cmd: PaletteCommand; score: number; idx: number }> = [];
  commands.forEach((cmd, idx) => {
    const label = cmd.label.toLowerCase();
    const haystack = `${label} ${cmd.group.toLowerCase()} ${(cmd.keywords ?? '').toLowerCase()} ${(cmd.hint ?? '').toLowerCase()}`;
    if (!terms.every((t) => haystack.includes(t))) return;
    let score = cmd.searchOnly ? 0 : 1;
    if (label.startsWith(terms[0])) score += 3;
    else if (label.includes(terms[0])) score += 1;
    scored.push({ cmd, score, idx });
  });
  if (scored.length > 0) {
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return scored.map((s) => s.cmd);
  }
  if (!terms.every((t) => t.length >= 3)) return [];
  const fuzzy: Array<{ cmd: PaletteCommand; score: number; idx: number }> = [];
  commands.forEach((cmd, idx) => {
    const label = cmd.label.toLowerCase();
    const haystack = `${label} ${cmd.group.toLowerCase()} ${(cmd.keywords ?? '').toLowerCase()}`;
    const words = haystack.match(/[a-z0-9]+/g) ?? [];
    const matchesAll = terms.every(
      (t) =>
        haystack.includes(t) ||
        words.some((w) => w.length >= 3 && isEditDistanceAtMostOne(t, w)),
    );
    if (!matchesAll) return;
    const labelWords = label.match(/[a-z0-9]+/g) ?? [];
    const score =
      (cmd.searchOnly ? 0 : 1) +
      (labelWords.some((w) => w.length >= 3 && isEditDistanceAtMostOne(terms[0], w)) ? 2 : 0);
    fuzzy.push({ cmd, score, idx });
  });
  fuzzy.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return fuzzy.map((s) => s.cmd);
}

/**
 * Keyboard-first quick-action menu (Ctrl/Cmd+K). Arrow keys move, Enter runs,
 * Escape closes. Rendered only while open so it costs nothing when hidden.
 */
export function CommandPalette({ open, commands, fallbackCommands, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const matchedResults = useMemo(() => filterPaletteCommands(commands, query), [commands, query]);
  const trimmedQuery = query.trim();
  const usingFallback = matchedResults.length === 0 && trimmedQuery.length > 0 && Boolean(fallbackCommands);
  const results = useMemo(() => {
    if (matchedResults.length > 0 || !trimmedQuery || !fallbackCommands) return matchedResults;
    return fallbackCommands(trimmedQuery);
  }, [matchedResults, trimmedQuery, fallbackCommands]);

  // Reset while closed (invisible) rather than on open, so keystrokes typed
  // immediately after Ctrl+K are never wiped by a late reset.
  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  if (!open) return null;

  const runAt = (index: number): void => {
    const cmd = results[index];
    if (!cmd || cmd.disabled) return;
    onClose();
    cmd.run();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((i) => (results.length === 0 ? 0 : (i + 1) % results.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((i) => (results.length === 0 ? 0 : (i - 1 + results.length) % results.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runAt(activeIndex);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  let lastGroup = '';
  return (
    <div
      className="kd-palette-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="kd-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleKeyDown}
      >
        <div className="kd-palette-search">
          <span className="kd-palette-search-icon" aria-hidden="true">
            <Icon name="search" />
          </span>
          <input
            ref={inputRef}
            autoFocus
            className="kd-palette-input"
            placeholder="Search commands, channels, drops, badges, emotes…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search commands"
          />
          <kbd className="kd-kbd">Esc</kbd>
        </div>
        <div className="kd-palette-list" ref={listRef} role="listbox">
          {usingFallback && results.length > 0 && (
            <div className="kd-muted" style={{ padding: '6px 12px 2px', fontSize: '12px' }}>
              No exact command matched &ldquo;{trimmedQuery}&rdquo; — try one of these:
            </div>
          )}
          {results.length === 0 ? (
            <div className="kd-palette-empty">No matching commands</div>
          ) : (
            results.map((cmd, index) => {
              const showGroup = cmd.group !== lastGroup;
              lastGroup = cmd.group;
              const active = index === activeIndex;
              return (
                <div key={cmd.id}>
                  {showGroup && <div className="kd-palette-group">{cmd.group}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-index={index}
                    disabled={cmd.disabled}
                    className={active ? 'kd-palette-item kd-palette-item-active' : 'kd-palette-item'}
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => runAt(index)}
                  >
                    <span>{cmd.label}</span>
                    {cmd.hint && <kbd className="kd-kbd">{cmd.hint}</kbd>}
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="kd-palette-footer kd-muted">
          <span>
            <kbd className="kd-kbd">↑</kbd> <kbd className="kd-kbd">↓</kbd> navigate
          </span>
          <span>
            <kbd className="kd-kbd">Enter</kbd> run
          </span>
          <span>
            <kbd className="kd-kbd">Alt</kbd>+<kbd className="kd-kbd">1-8</kbd> tabs
          </span>
        </div>
      </div>
    </div>
  );
}
