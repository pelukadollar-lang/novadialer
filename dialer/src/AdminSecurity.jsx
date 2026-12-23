import { useState, useEffect, useCallback, Fragment } from 'react';
import { API } from './api';
import './AdminSecurity.css';

/* Navegador + sistema a partir del user-agent (solo para que el admin reconozca el equipo) */
function deviceLabel(ua) {
  const s = String(ua || '');
  if (!s) return '—';
  const br = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Otro';
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Mac OS/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${br} · ${os}` : br;
}
const fmt = (iso) => { try { return new Date(iso).toLocaleString(); } catch { return iso || '—'; } };

export default function AdminSecurity({ token }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [hours, setHours] = useState(24);
  const [minIps, setMinIps] = useState(3);
  const [open, setOpen] = useState({});
  const [ipInput, setIpInput] = useState({});

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const r = await fetch(`${API}/csp/security/login-alerts?hours=${hours}&min_ips=${minIps}`, { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => ({}));
      if (d.ok) setData(d); else setErr(d.error || 'No se pudo cargar');
    } catch { setErr('Sin conexión con el servidor'); }
    setLoading(false);
  }, [token, hours, minIps]);

  useEffect(() => { load(); }, [load]);

  const setLock = async (userId, ip) => {
    setMsg('');
    try {
      const r = await fetch(`${API}/csp/security/sip-lock`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, ip: ip || '' }),
      });
      const d = await r.json().catch(() => ({}));
      if (d.ok) {
        setMsg(ip ? `🔒 ${d.username}: solo podrá usar el teléfono desde ${ip}` : `🔓 ${d.username}: bloqueo por IP quitado`);
        setIpInput((m) => ({ ...m, [userId]: '' }));
        load();
      } else setMsg(`❌ ${d.error || 'No se pudo guardar'}`);
    } catch { setMsg('❌ Sin conexión con el servidor'); }
  };

  const alerts = data?.alerts || [];
  const locks = data?.locks || [];
  const recent = data?.recent || [];

  return (
    <section className="cs-card as-wrap" style={{ marginTop: 16 }}>
      <div className="cs-section-head">
        <h3>Seguridad de acceso</h3>
        <button className="cs-link-btn" type="button" onClick={load}>{loading ? 'Cargando…' : 'Refrescar'}</button>
      </div>
      <p className="as-help">
        Cada cuenta solo puede tener <b>una sesión web activa</b>: al entrar desde otro equipo, el anterior se cierra solo.
        Aquí ves las cuentas que entran desde muchas IPs (posible cuenta compartida) y puedes fijarles la IP del teléfono SIP.
        El admin y los encargados quedan fuera de estas alertas.
      </p>

      <div className="as-filters">
        <label>Ventana
          <select className="cs-field" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            <option value={6}>6 horas</option><option value={24}>24 horas</option><option value={72}>3 días</option><option value={168}>7 días</option>
          </select>
        </label>
        <label>Alertar desde
          <select className="cs-field" value={minIps} onChange={(e) => setMinIps(Number(e.target.value))}>
            {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} IPs distintas</option>)}
          </select>
        </label>
      </div>

      {err && <div className="as-msg as-err">{err}</div>}
      {msg && <div className="as-msg">{msg}</div>}

      <div className="as-title">
        Cuentas con alerta
        <span className={`as-count${alerts.length ? ' hot' : ''}`}>{alerts.length}</span>
      </div>
      {alerts.length === 0 ? (
        <div className="as-empty">Sin alertas: ninguna cuenta entró desde {minIps} o más IPs en las últimas {hours} horas.</div>
      ) : (
        <div className="as-scroll">
          <table className="cs-table as-table">
            <thead>
              <tr><th>Usuario</th><th>IPs</th><th>Logins</th><th>Último acceso</th><th>Bloqueo SIP por IP</th><th /></tr>
            </thead>
            <tbody>
              {alerts.map((a) => (
                <Fragment key={a.user_id}>
                  <tr className={a.status === 'suspended' ? 'is-off' : ''}>
                    <td><b>{a.username}</b>{a.status === 'suspended' && <span className="cs-tag cs-tag-note" style={{ marginLeft: 6 }}>Suspendida</span>}</td>
                    <td><span className={`as-pill${a.distinct_ips >= minIps + 2 ? ' hot' : ''}`}>{a.distinct_ips}</span></td>
                    <td>{a.logins}</td>
                    <td><div>{fmt(a.last_login)}</div><div className="as-mono as-dim">{a.last_ip}</div></td>
                    <td>
                      {a.sip_allowed_ip ? (
                        <div className="as-lock">
                          <span className="cs-tag cs-tag-new as-mono">🔒 {a.sip_allowed_ip}</span>
                          <button type="button" className="cs-link-btn" onClick={() => setLock(a.user_id, '')}>Quitar</button>
                        </div>
                      ) : (
                        <div className="as-lock">
                          <input className="cs-field as-ip" placeholder="IP permitida" value={ipInput[a.user_id] || ''} onChange={(e) => setIpInput((m) => ({ ...m, [a.user_id]: e.target.value }))} />
                          <button type="button" className="cs-btn as-mini" disabled={!(ipInput[a.user_id] || '').trim()} onClick={() => setLock(a.user_id, (ipInput[a.user_id] || '').trim())}>Fijar</button>
                          <button type="button" className="cs-link-btn" title="Usar la IP del último acceso" onClick={() => setLock(a.user_id, a.last_ip)}>Última IP</button>
                        </div>
                      )}
                    </td>
                    <td><button type="button" className="cs-link-btn" onClick={() => setOpen((o) => ({ ...o, [a.user_id]: !o[a.user_id] }))}>{open[a.user_id] ? 'Ocultar' : 'Ver IPs'}</button></td>
                  </tr>
                  {open[a.user_id] && (
                    <tr className="as-detail"><td colSpan={6}>
                      {a.ips.map((i) => (
                        <span key={i.ip} className="as-chip"><span className="as-mono">{i.ip}</span> · {i.count}× · {fmt(i.last)}</span>
                      ))}
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {locks.length > 0 && (
        <>
          <div className="as-title">Cuentas con bloqueo SIP por IP <span className="as-count">{locks.length}</span></div>
          <div className="as-locks">
            {locks.map((l) => (
              <span key={l.user_id} className="as-chip">
                <b>{l.username}</b> <span className="as-mono">🔒 {l.sip_allowed_ip}</span>
                <button type="button" className="cs-link-btn" onClick={() => setLock(l.user_id, '')}>Quitar</button>
              </span>
            ))}
          </div>
        </>
      )}

      <div className="as-title">Últimos accesos</div>
      {recent.length === 0 ? <div className="as-empty">Todavía no hay accesos registrados.</div> : (
        <div className="as-scroll as-recent">
          <table className="cs-table as-table is-compact">
            <thead><tr><th>Fecha</th><th>Usuario</th><th>IP</th><th>Equipo</th></tr></thead>
            <tbody>
              {recent.map((e, i) => (
                <tr key={i}><td>{fmt(e.at)}</td><td>{e.username}</td><td className="as-mono">{e.ip}</td><td className="as-dim">{deviceLabel(e.user_agent)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
