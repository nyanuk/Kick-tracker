import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { HUD_SHADOW_STYLES, HudApp } from './HudApp.js';

export interface ReactRootLike {
  render(children: ReactNode): void;
  unmount(): void;
}

export const HUD_HOST_ID = 'kick-tracker-hud-root';

/**
 * Mount the collapsible Kick Tracker HUD inside an open ShadowRoot on `doc`
 * and return an idempotent cleanup function.
 */
export function mountHud(
  doc: Document,
  createRootFn: (container: Element | DocumentFragment) => ReactRootLike = createRoot,
): () => void {
  if (typeof doc?.createElement !== 'function') {
    return () => {};
  }

  const containerTarget = doc.body ?? doc.documentElement;
  if (!containerTarget || typeof containerTarget.appendChild !== 'function') {
    return () => {};
  }

  const existing = typeof doc.getElementById === 'function' ? doc.getElementById(HUD_HOST_ID) : null;
  if (existing && typeof existing.remove === 'function') {
    existing.remove();
  }

  const host = doc.createElement('div');
  host.id = HUD_HOST_ID;
  host.style.position = 'fixed';
  host.style.top = '0';
  host.style.left = '0';
  host.style.zIndex = '2147483640';
  host.style.pointerEvents = 'none';

  if (typeof host.attachShadow !== 'function') {
    return () => {};
  }

  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = doc.createElement('style');
  styleEl.textContent = HUD_SHADOW_STYLES;
  shadow.appendChild(styleEl);

  const mountEl = doc.createElement('div');
  mountEl.id = 'kick-tracker-hud-mount';
  shadow.appendChild(mountEl);

  containerTarget.appendChild(host);

  const root = createRootFn(mountEl);
  root.render(<HudApp />);

  let unmounted = false;
  return () => {
    if (unmounted) return;
    unmounted = true;
    try {
      root.unmount();
    } catch {
      // Ignore React unmount errors during page teardown.
    }
    try {
      host.remove();
    } catch {
      // Ignore if host already detached.
    }
  };
}
