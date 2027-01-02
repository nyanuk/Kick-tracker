import { Icon } from './Icon.js';
import type { ReactNode } from 'react';
import { DrillSection, useDrillIn } from './DrillIn.js';

export interface CollapsibleSectionProps {
  title: string;
  subtitle?: string;
  summaryRight?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * Accordion card built on native `<details>`/`<summary>` so it works without
 * JS state, keeps content in the DOM (searchable, SSR-renderable), and supports
 * keyboard toggling out of the box.
 */
export function CollapsibleSection({
  title,
  subtitle,
  summaryRight,
  defaultOpen = false,
  className,
  children,
}: CollapsibleSectionProps) {
  // Inside a click-through group the section becomes a row that opens a page.
  if (useDrillIn()) {
    return (
      <DrillSection title={title} subtitle={subtitle} summaryRight={summaryRight}>
        {children}
      </DrillSection>
    );
  }
  const classes = ['kd-card', 'kd-disclosure', className].filter(Boolean).join(' ');
  return (
    <details className={classes} open={defaultOpen ? true : undefined}>
      <summary className="kd-disclosure-summary">
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: '1 1 240px' }}>
          <h2 className="kd-section-title">{title}</h2>
          {subtitle && <p className="kd-muted kd-subtext">{subtitle}</p>}
        </div>
        {summaryRight && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              flexWrap: 'wrap',
              justifyContent: 'flex-end',
              flex: '0 1 auto',
            }}
          >
            {summaryRight}
          </div>
        )}
        <span className="kd-disclosure-chevron" aria-hidden="true">
          <Icon name="down" />
        </span>
      </summary>
      <div className="kd-disclosure-body">{children}</div>
    </details>
  );
}
