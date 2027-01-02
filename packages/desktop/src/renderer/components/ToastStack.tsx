import { Icon } from './Icon.js';
import { useCallback, useEffect, useRef, useState } from 'react';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  leaving?: boolean;
}

const TOAST_VISIBLE_MS = 3_200;
const TOAST_EXIT_MS = 180;
const MAX_TOASTS = 4;

/**
 * Small toast queue: auto-dismisses after ~3s with an exit animation and
 * caps the stack so bursts of actions never flood the screen.
 */
export function useToasts(): {
  toasts: ToastItem[];
  pushToast: (tone: ToastTone, message: string) => void;
  dismissToast: (id: number) => void;
} {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismissToast = useCallback((id: number) => {
    setToasts((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    const removeTimer = setTimeout(() => {
      setToasts((list) => list.filter((t) => t.id !== id));
      timers.current.delete(id);
    }, TOAST_EXIT_MS);
    const existing = timers.current.get(id);
    if (existing) clearTimeout(existing);
    timers.current.set(id, removeTimer);
  }, []);

  const pushToast = useCallback(
    (tone: ToastTone, message: string) => {
      const id = nextId.current++;
      setToasts((list) => [...list, { id, tone, message }].slice(-MAX_TOASTS));
      timers.current.set(
        id,
        setTimeout(() => dismissToast(id), TOAST_VISIBLE_MS),
      );
    },
    [dismissToast],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((t) => clearTimeout(t));
      map.clear();
    };
  }, []);

  return { toasts, pushToast, dismissToast };
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="kd-toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`kd-toast kd-toast-${toast.tone}${toast.leaving ? ' kd-toast-leaving' : ''}`}
        >
          <span className="kd-toast-icon" aria-hidden="true">
            <Icon name={toast.tone === 'success' ? 'check' : 'alert'} />
          </span>
          <span className="kd-toast-message">{toast.message}</span>
          <button
            type="button"
            className="kd-toast-close"
            aria-label="Dismiss notification"
            onClick={() => onDismiss(toast.id)}
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}
