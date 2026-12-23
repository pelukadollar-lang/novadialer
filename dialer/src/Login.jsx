import { useState, useRef, useEffect } from 'react';
import LockLogin from './LockLogin';
import LoginClassic from './LoginClassic';
import './LockLogin.css';
import './LoginContact.css';

/* hCaptcha se renderiza solo al cargar su script: al cambiar de pantalla lo recargamos
   para que el widget de la pantalla nueva aparezca. */
function reloadCaptchaScript() {
  try {
    document.getElementById('hcaptcha-script')?.remove();
    delete window.hcaptcha;
  } catch { /* nada */ }
}

/* Aviso de código nuevo: se muestra una sola vez (en el servidor solo queda un hash). */
function NewCodeModal({ code, onDone }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); } catch { /* sin portapapeles */ }
  };
  return (
    <div className="lk-modal" role="dialog" aria-modal="true" aria-label="Tu código de acceso">
      <div className="lk-modal-card">
        <h2>Tu combinación del candado</h2>
        <p>Desde ahora entras con estas 6 ruedas, sin usuario. <b>Anótala ahora</b>: por seguridad no se vuelve a mostrar.</p>
        <div className="lk-modal-digits" aria-label={`Código ${code.split('').join(' ')}`}>
          {code.split('').map((d, i) => <span key={i}>{d}</span>)}
        </div>
        <div className="lk-modal-row">
          <button type="button" className="lk-btn" onClick={copy}>{copied ? 'Copiado ✓' : 'Copiar'}</button>
          <button type="button" className="lk-btn" onClick={onDone}>Ya lo anoté, entrar</button>
        </div>
      </div>
    </div>
  );
}


/* Contacto de soporte: abajo en la pantalla de acceso */
const TELEGRAM_USER = 'peluka20';
const WHATSAPP_NUM = '19292314355';
function ContactBar() {
  return (
    <nav className="nd-contact" aria-label="Contact">
      <span className="nd-contact-label">Need access or help?</span>
      <a className="nd-contact-btn nd-tg" href={`https://t.me/${TELEGRAM_USER}`} target="_blank" rel="noopener noreferrer">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden><path d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.7.8l-4.8-3.6-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.9 8.9-8c.4-.3-.1-.5-.6-.2L6.5 13 1.8 11.5c-1-.3-1-1 .2-1.500L20.400 3c.9-.3 1.600.2 1.500 1.300z"/></svg>
        Telegram
      </a>
      <a className="nd-contact-btn nd-wa" href={`https://wa.me/${WHATSAPP_NUM}?text=${encodeURIComponent('Hi, I need help with Glizzy Zaza')}`} target="_blank" rel="noopener noreferrer">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden><path d="M12 2a10 10 0 0 0-8.600 15.100L2 22l5-1.300A10 10 0 1 0 12 2zm5.800 14.200c-.2.700-1.400 1.300-1.900 1.300-.5.100-1.100.1-1.800-.1-.4-.1-1-.3-1.700-.6-3-1.300-4.900-4.300-5-4.500-.1-.2-1.200-1.600-1.200-3s.8-2.100 1-2.400c.3-.3.600-.3.800-.3h.6c.2 0 .4 0 .6.500l.9 2.100c.1.200.1.400 0 .6l-.3.500-.4.500c-.1.200-.3.400-.1.700.2.300.8 1.300 1.700 2.100 1.100 1 2.100 1.300 2.400 1.500.3.100.5.100.6-.1l.9-1.100c.2-.3.400-.2.700-.1l2 .9c.300.1.500.2.600.3.100.2.100.800-.1 1.500z"/></svg>
        WhatsApp
      </a>
    </nav>
  );
}

/* Aviso de sesión cerrada (otro dispositivo entró con la cuenta) o cuenta suspendida */
function readNotice() {
  try {
    const raw = sessionStorage.getItem('novadialer_notice');
    if (!raw) return null;
    sessionStorage.removeItem('novadialer_notice');
    const o = JSON.parse(raw);
    return o && o.message ? { type: o.type, message: String(o.message) } : null;
  } catch { return null; }
}

export default function Login({ onLogin }) {
  const [view, setView] = useState('lock');
  const [notice, setNotice] = useState(readNotice);
  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(null), 14000);
    return () => clearTimeout(id);
  }, [notice]);
  const [newCode, setNewCode] = useState(null);
  const pending = useRef(null);

  const finish = (token, user, accessCodeNew) => {
    if (accessCodeNew) { pending.current = [token, user]; setNewCode(accessCodeNew); return; }
    onLogin(token, user);
  };
  const go = (v) => { reloadCaptchaScript(); setView(v); };

  return (
    <>
      {view === 'classic'
        ? (
          <>
            <LoginClassic onLogin={finish} />
            <button type="button" className="lk-back" onClick={() => go('lock')}>← Volver al candado</button>
          </>
        )
        : <LockLogin onLogin={finish} onClassic={() => go('classic')} />}
      <ContactBar />
      {notice && (
        <div className={`nd-notice${notice.type === 'session' ? ' is-session' : ''}`} role="alert">
          <span>{notice.message}</span>
          <button type="button" aria-label="Cerrar aviso" onClick={() => setNotice(null)}>×</button>
        </div>
      )}
      {newCode && (
        <NewCodeModal code={newCode} onDone={() => { const [t, u] = pending.current || []; setNewCode(null); if (t) onLogin(t, u); }} />
      )}
    </>
  );
}
