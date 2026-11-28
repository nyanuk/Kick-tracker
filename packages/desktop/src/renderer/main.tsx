import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

function DesktopAppShell() {
  return (
    <main style={{ padding: '24px' }}>
      <h1 style={{ color: '#53FC18', margin: 0 }}>Kick Tracker Desktop</h1>
      <p style={{ color: '#9BA3A7' }}>Dashboard initializing…</p>
    </main>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <DesktopAppShell />
    </StrictMode>,
  );
}
