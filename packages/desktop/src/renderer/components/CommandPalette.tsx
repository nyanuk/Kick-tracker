import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  hint?: string;
  keywords?: string;
  disabled?: boolean;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}

/**
 * Rank commands against a free-text query. Every whitespace-separated term must
 * match the label, group, or keywords; label-prefix matches sort first.
 */
export function filterPaletteCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...commands];
  const scored: Array<{ cmd: PaletteCommand; score: number; idx: number }> = [];
  commands.forEach((cmd, idx) => {
    const label = cmd.label.toLowerCase();
    const haystack = `${label} ${cmd.group.toLowerCase()} ${(cmd.keywords ?? '').toLowerCase()}`;
    if (!terms.every((t) => haystack.includes(t))) return;
    let score = 0;
    if (label.startsWith(terms[0])) score += 3;
    else if (label.includes(terms[0])) score += 1;
    scored.push({ cmd, score, idx });
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.cmd);
}

/**
 * Keyboard-first quick-action menu (Ctrl/Cmd+K). Arrow keys move, Enter runs,
 * Escape closes. Rendered only while open so it costs nothing when hidden.
 */
export function CommandPalette({ open, commands, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const results = useMemo(() => filterPaletteCommands(commands, query), [commands, query]);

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
            ⌕
          </span>
          <input
            ref={inputRef}
            autoFocus
            className="kd-palette-input"
            placeholder="Type a command or jump to a tab…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search commands"
          />
          <kbd className="kd-kbd">Esc</kbd>
        </div>
        <div className="kd-palette-list" ref={listRef} role="listbox">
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
            <kbd className="kd-kbd">Alt</kbd>+<kbd className="kd-kbd">1-6</kbd> tabs
          </span>
        </div>
      </div>
    </div>
  );
}
