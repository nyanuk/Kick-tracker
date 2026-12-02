import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface ModalPortalProps {
  children: ReactNode;
  onClose?: () => void;
}

/**
 * Render modal overlays at `document.body` so ancestor animations/transforms
 * inside tab panels never trap `position: fixed` viewport centering.
 */
export function ModalPortal({ children, onClose }: ModalPortalProps) {
  useEffect(() => {
    if (!onClose || typeof document === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(children, document.body);
  }
  return <>{children}</>;
}
