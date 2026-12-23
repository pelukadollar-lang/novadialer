import { useState, useEffect, useCallback } from 'react';
import { API } from './api';

/**
 * Tarjeta "Vincular Telegram" (en Settings): genera un código de un solo uso (10 min)
 * para que el cliente lo envíe al bot con /vincular. Nunca pide contraseñas aquí.
 */
export default function TelegramLink({ token }) {
  const [status, setStatus] = useState(null);
  const [code, setCode] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${API}/users/telegram/status`, { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => ({}));
      if (d.ok) setStatus(d);
    } catch { /* red */ }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!secondsLeft) return undefined;
    const id = setInterval(() => setSecondsLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [secondsLeft]);

  const generate = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await fetch(`${API}/users/telegram/link-code`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => ({}));
      if (d.ok) { setCode(d.code); setSecondsLeft((d.expires_in_min || 10) * 60); }
      else setMsg(d.error || 'No se pudo generar el código');
    } catch { setMsg('Error de conexión'); }
    setBusy(false);
  };

  const unlink = async () => {
    if (!window.confirm('¿Desvincular Telegram de tu cuenta?')) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch(`${API}/users/telegram/unlink`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => ({}));
      if (d.ok) { setStatus({ linked: false }); setCode(null); setMsg('Telegram desvinculado.'); } else setMsg(d.error || 'Error');
    } catch { setMsg('Error de conexión'); }
    setBusy(false);
  };

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const ss = String(secondsLeft % 60).padStart(2, '0');

  return (
    <section className="cs-card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>Telegram</h3>
      <p style={{ color: 'rgba(229,231,235,0.6)', marginBottom: 16, maxWidth: 560 }}>
        Vincula tu cuenta al bot <b>@GlizzyZaza_bot</b> para ver tu saldo, tus últimas llamadas, cambiar tu Caller ID
        y generar un link de recarga, todo desde Telegram. El bot nunca te pedirá tu contraseña.
      </p>

      {status?.linked ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span className="cs-tag cs-tag-new">✅ Vinculado{status.telegram_username ? ` como @${status.telegram_username}` : ''}</span>
          <button className="cs-btn" type="button" disabled={busy} onClick={unlink}>Desvincular</button>
        </div>
      ) : code ? (
        <div style={{ display: 'grid', gap: 10, maxWidth: 380 }}>
          <div style={{ fontSize: 13, color: 'rgba(229,231,235,0.7)' }}>
            Abre <b>@GlizzyZaza_bot</b> en Telegram y envía:
          </div>
          <div className="cs-field" style={{ textAlign: 'center', fontSize: 22, fontWeight: 800, letterSpacing: 4, fontFamily: 'ui-monospace, monospace' }}>
            /vincular {code}
          </div>
          <div style={{ fontSize: 12, color: secondsLeft < 60 ? '#ff8080' : 'rgba(229,231,235,0.5)' }}>
            {secondsLeft > 0 ? `Válido por ${mm}:${ss}` : 'El código ya expiró, genera uno nuevo.'}
          </div>
          <button className="cs-btn cs-btn-primary" type="button" disabled={busy} onClick={generate}>Generar otro código</button>
        </div>
      ) : (
        <button className="cs-btn cs-btn-primary" type="button" disabled={busy} onClick={generate}>Vincular Telegram</button>
      )}
      {msg && <p className={msg.includes('desvinculado') ? 'cs-msg-ok' : 'cs-msg-err'} style={{ marginTop: 12 }}>{msg}</p>}
    </section>
  );
}
