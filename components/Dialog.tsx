'use client';

import { useEffect, useRef } from 'react';

/** Native <dialog>: focus trap and Escape come with the browser. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <header><h2>{title}</h2><button className="link" onClick={() => ref.current?.close()}>Close</button></header>
      {children}
    </dialog>
  );
}
