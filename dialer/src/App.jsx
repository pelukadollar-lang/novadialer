import { useState, useEffect, useRef } from 'react';
import Login from './Login';
import Dialer from './Dialer';
import ResetPassword from './ResetPassword';
import CanvasBillsBackground from './CanvasBillsBackground';
import { API } from './api';
import MusicPlayer from './MusicPlayer';

const DIALER_TITLE = 'Glizzy Zaza';

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    document.title = DIALER_TITLE;
  }, []);

  const [token, setToken] = useState(() => localStorage.getItem('novadialer_token'));
  const [serverError, setServerError] = useState(false);
  const [resetKey, setResetKey] = useState(0);

  const onLogoutRef = useRef(null);
  useEffect(() => {
    const originalFetch = window.fetch;
    window.fetch = function (...args) {
      return originalFetch.apply(this, args).then(async (res) => {
        if (res.status === 401) {
          try {
            const data = await res.clone().json();
            if (data && data.code === 'SESSION_REPLACED') {
              sessionStorage.setItem('novadialer_notice', JSON.stringify({ type: 'session', message: data.message || 'Tu sesión se cerró porque la cuenta entró desde otro dispositivo.' }));
            }
          } catch { /* sin JSON */ }
          if (onLogoutRef.current) onLogoutRef.current();
        }
        if (res.status === 403) {
          try {
            const data = await res.clone().json();
            if (data && data.code === 'SUSPENDED') {
              const msg = data.message || data.error || 'Tu cuenta está suspendida.';
              try {
                sessionStorage.setItem('novadialer_notice', JSON.stringify({ type: 'suspended', message: msg }));
              } catch {}
              if (onLogoutRef.current) onLogoutRef.current();
            }
          } catch {
            /* no JSON o otro 403 */
          }
        }
        return res;
      });
    };
    return () => { window.fetch = originalFetch; };
  }, []);

  const checkSession = () => {
    setServerError(false);
    setLoading(true);
    if (!token) {
      setLoading(false);
      return;
    }
    fetch(`${API}/users/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        return { ok: r.ok, status: r.status, user: r.ok ? data : null, data };
      })
      .catch(() => ({ ok: false, status: 0, user: null, data: null }))
      .then((me) => {
        if (me.status === 401) {
          if (me.data && me.data.code === 'SESSION_REPLACED') {
            try { sessionStorage.setItem('novadialer_notice', JSON.stringify({ type: 'session', message: me.data.message || 'Tu sesión se cerró porque la cuenta entró desde otro dispositivo.' })); } catch {}
          }
          localStorage.removeItem('novadialer_token');
          setUser(null);
          setServerError(false);
          return;
        }
        if (me.status === 403 && me.data && me.data.code === 'SUSPENDED') {
          localStorage.removeItem('novadialer_token');
          setToken(null);
          setUser(null);
          setServerError(false);
          try {
            sessionStorage.setItem(
              'novadialer_notice',
              JSON.stringify({
                type: 'suspended',
                message: me.data.message || me.data.error || 'Tu cuenta está suspendida.',
              })
            );
          } catch {}
          return;
        }
        if (me.status === 0 || !me.ok) {
          setServerError(true);
          setUser(null);
          return;
        }
        setServerError(false);
        setUser(me.user);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    checkSession();
  }, [token]);

  const onLogin = (newToken, userData) => {
    localStorage.setItem('novadialer_token', newToken);
    setToken(newToken);
    setUser(userData);
  };

  const onLogout = () => {
    localStorage.removeItem('novadialer_token');
    setToken(null);
    setUser(null);
  };
  onLogoutRef.current = onLogout;

  const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
  const searchToken = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('token') : null;
  const showResetPage = !token && (pathname === '/reset-password' || pathname === '/reset-password/' || searchToken);

  const onResetDone = () => {
    window.history.replaceState({}, '', '/');
    setResetKey((k) => k + 1);
  };

  if (loading) return <div style={{ position: 'fixed', inset: 0, background: '#04070b' }} aria-busy="true" />;
  if (!token && showResetPage) return <ResetPassword token={searchToken} onDone={onResetDone} />;
  if (!token) return (<><Login onLogin={onLogin} /><MusicPlayer /></>);
  if (!user && serverError) {
    return (
      <div className="cs-login">
        <CanvasBillsBackground count={85} opacity={0.78} />
        <div className="cs-login-card">
          <div className="cs-login-head">
            <div className="cs-logo" />
            <div>
              <h1>Glizzy Zaza</h1>
              <p className="cs-login-sub">Servidor no disponible</p>
            </div>
          </div>
          <p style={{ color: 'rgba(229,231,235,0.75)', marginTop: 0 }}>
            No se pudo conectar al servidor.{' '}
            {API.startsWith('http') ? (
              <>Comprueba que el backend esté en marcha: <strong>{API}</strong></>
            ) : (
              <>Comprueba que el backend esté en marcha (por ejemplo abre <a href="/api/health" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>/api/health</a> en esta pestaña). Si responde, pulsa Reintentar.</>
            )}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
            <button className="cs-btn cs-btn-primary" onClick={checkSession}>
              Reintentar
            </button>
            <button className="cs-btn" onClick={onLogout}>
              Cerrar sesión
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!user) {
    return (
      <div className="cs-login">
        <CanvasBillsBackground count={85} opacity={0.78} />
        <div className="cs-login-card">
          <div className="cs-login-head">
            <div className="cs-logo" />
            <div>
              <h1>Glizzy Zaza</h1>
              <p className="cs-login-sub">Sesión inválida</p>
            </div>
          </div>
          <p style={{ color: 'rgba(229,231,235,0.65)', marginTop: 0 }}>
            No pudimos validar tu sesión. Vuelve a iniciar.
          </p>
          <button className="cs-btn cs-btn-primary" onClick={onLogout} style={{ width: '100%' }}>
            Volver al login
          </button>
        </div>
      </div>
    );
  }

  return (<><Dialer user={user} token={token} onLogout={onLogout} /><MusicPlayer inApp /></>);
}
