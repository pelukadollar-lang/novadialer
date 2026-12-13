import { useEffect, useState } from 'react';

/* Avisos breves. Desde cualquier archivo: toast('Mensaje', 'ok' | 'info' | 'warn') */
export function toast(message, type = 'info') {
  window.dispatchEvent(new CustomEvent('cs-toast', { detail: { message, type, id: Math.random().toString(36).slice(2) } }));
}

const TTL = 4800;
const ICONS = {
  ok: <path d="M20 6 9 17l-5-5" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v5h1" /></>,
  warn: <><path d="M12 3 2 21h20L12 3z" /><path d="M12 10v5M12 18h.01" /></>,
};

export function ToastHost() {
  const [items, setItems] = useState([]);

  useEffect(() => {
    const onToast = (e) => {
      const t = e.detail;
      setItems((prev) => [...prev.slice(-3), t]);
      setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== t.id)), TTL);
    };
    window.addEventListener('cs-toast', onToast);
    return () => window.removeEventListener('cs-toast', onToast);
  }, []);

  return (
    <div className="cs-toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`cs-toast is-${t.type}`}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{ICONS[t.type] || ICONS.info}</svg>
          <span>{t.message}</span>
          <button type="button" aria-label="Cerrar aviso" onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}>×</button>
        </div>
      ))}
    </div>
  );
}
