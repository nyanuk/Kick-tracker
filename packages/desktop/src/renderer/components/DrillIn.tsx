import { Icon } from './Icon.js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface DrillInContextValue {
  openKey: string | null;
  open: (key: string) => void;
  close: () => void;
}

const DrillInContext = createContext<DrillInContextValue | null>(null);

/** The surrounding click-through group, or null outside one. */
export function useDrillIn(): DrillInContextValue | null {
  return useContext(DrillInContext);
}

/**
 * Turns every section inside it into a one-line row. Clicking a row shows only
 * that section, with a Back button; everything else on the page is hidden.
 */
export function DrillInGroup({ children }: { children: ReactNode }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const open = useCallback((key: string) => setOpenKey(key), []);
  const close = useCallback(() => setOpenKey(null), []);
  const value = useMemo(() => ({ openKey, open, close }), [openKey, open, close]);

  const mountedRef = useRef(false);

  useEffect(() => {
    // Start each page (and the list again after Back) at the top.
    if (mountedRef.current) rootRef.current?.scrollIntoView?.({ block: 'start' });
    mountedRef.current = true;
    if (openKey === null) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) setOpenKey(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openKey]);

  return (
    <DrillInContext.Provider value={value}>
      <div ref={rootRef} className={openKey ? 'kd-drill-group is-open' : 'kd-drill-group'}>
        {children}
      </div>
    </DrillInContext.Provider>
  );
}

export interface DrillSectionProps {
  title: string;
  /** One short line under the title in the list. */
  subtitle?: string;
  /** Current value shown at the right of the row, e.g. "On" or "3 messages". */
  summaryRight?: ReactNode;
  children: ReactNode;
}

/** A row in a DrillInGroup that opens into its own page. */
export function DrillSection({ title, subtitle, summaryRight, children }: DrillSectionProps) {
  const ctx = useDrillIn();
  if (ctx && ctx.openKey === title) {
    return (
      <section className="kd-card kd-drill-page kd-drill-active">
        <button type="button" className="kd-drill-back" onClick={ctx.close}>
          <Icon name="left" />
          Back
        </button>
        <div className="kd-drill-page-head">
          <div style={{ minWidth: 0, flex: '1 1 240px' }}>
            <h2 className="kd-section-title">{title}</h2>
            {subtitle && <p className="kd-muted kd-subtext">{subtitle}</p>}
          </div>
          {summaryRight && <div className="kd-drill-value">{summaryRight}</div>}
        </div>
        <div className="kd-drill-body">{children}</div>
      </section>
    );
  }
  return (
    <>
      <div
        role="button"
        tabIndex={0}
        className="kd-drill-row"
        onClick={() => ctx?.open(title)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            ctx?.open(title);
          }
        }}
      >
        <div className="kd-drill-row-text">
          <span className="kd-drill-row-title">{title}</span>
          {subtitle && <span className="kd-drill-row-sub">{subtitle}</span>}
        </div>
        {summaryRight && <div className="kd-drill-value">{summaryRight}</div>}
        <span className="kd-drill-chevron" aria-hidden="true">
          <Icon name="right" />
        </span>
      </div>
      <div hidden>{children}</div>
    </>
  );
}

/** Small label above a run of rows. Hidden while a row is open. */
export function DrillHeading({ children }: { children: ReactNode }) {
  return <h3 className="kd-drill-heading">{children}</h3>;
}
