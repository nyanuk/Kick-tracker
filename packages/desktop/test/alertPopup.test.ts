import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {}, screen: {} }));

const { buildAlertPopupHtml } = await import('../src/main/alertPopup.js');

describe('buildAlertPopupHtml', () => {
  it('pulses, escapes text and links each button to its id', () => {
    const html = buildAlertPopupHtml('Badge <open>', 'COLORFUL & more', [
      { id: 'default', label: 'Open in Opera', primary: true },
      { id: 'edge', label: 'Open in Edge' },
    ]);
    expect(html).toContain('@keyframes pulse');
    expect(html).toContain('Badge &lt;open&gt;');
    expect(html).toContain('COLORFUL &amp; more');
    expect(html).toContain('href="https://kt-alert.invalid/default"');
    expect(html).toContain('href="https://kt-alert.invalid/edge"');
    expect(html).toContain('href="https://kt-alert.invalid/dismiss"');
    expect(html).not.toContain('<open>');
  });
});
