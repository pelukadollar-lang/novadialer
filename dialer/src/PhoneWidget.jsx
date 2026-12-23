import { useState, useEffect, useCallback, useRef } from 'react';
import { API } from './api';
import { toast } from './Toasts';

/* ════════════════════════════════════════════
   BASE DE DATOS DE EMPRESAS POR NÚMERO
════════════════════════════════════════════ */
const COMPANIES = [
  // ── Bancos principales ──
  { name: 'Bank of America',  domain: 'bankofamerica.com',   prefixes: ['18004321000','18667880200','180042','18004223333','18002221822','18008413323','18006886086'], bg: '#c0392b' },
  { name: 'Chase Bank',       domain: 'chase.com',            prefixes: ['18004323117','18005243880','18009350045','18003064391','18888684917','18009359935'], bg: '#1565C0' },
  { name: 'Wells Fargo',      domain: 'wellsfargo.com',       prefixes: ['18009693557','18006378010','18669477523','18777272932','18773279474','18008691401','18003576675','18003579378','18009562443','18008950389','18004784176','18888671536','22','23'], bg: '#B71C1C' },
  { name: 'Citibank',         domain: 'citi.com',             prefixes: ['18002845000','18006424720','18888124932','18003747676','18004280083','18882484226','18009479100','18003749700','18009505114'], bg: '#0D47A1' },
  { name: 'American Express', domain: 'americanexpress.com',  prefixes: ['18002974485','18002974450','18667662583','18003274496'], bg: '#01579B' },
  { name: 'Capital One',      domain: 'capitalone.com',       prefixes: ['18774837528','18003271380','18003274747','18775831869','24','25'], bg: '#CC0000' },
  { name: 'Key Bank',         domain: 'key.com',              prefixes: ['19','18005392968'], bg: '#003366' },
  { name: 'Discover',         domain: 'discover.com',         prefixes: ['18002474747','18003625949','18008473938','20'], bg: '#E65100' },
  { name: 'Fifth Third Bank', domain: '53.com',               prefixes: ['18009723030','18668535278','18009723278','18009721500','18009728900'], bg: '#006633' },
  { name: 'TD Bank',          domain: 'td.com',               prefixes: ['18883431660','18558288963','18003933000','18552787023'], bg: '#2c7a3a' },
  { name: 'PNC Bank',         domain: 'pnc.com',              prefixes: ['18887626265','18003749500','18773684784','18662232280'], bg: '#F60000' },
  { name: 'US Bank',          domain: 'usbank.com',           prefixes: ['18008725000','18668720004','18006857216','18558736832','18008722657'], bg: '#003B71' },
  { name: 'Ally Financial',   domain: 'ally.com',             prefixes: ['18882252559','18773582275','18888254699'], bg: '#6B0F9C' },
  { name: 'SunTrust/Truist',  domain: 'truist.com',           prefixes: ['18004461141','18446083768','18778822265','18444878478'], bg: '#5D2E8C' },
  { name: 'Regions Bank',     domain: 'regions.com',          prefixes: ['18003743488','18667454102','18005341921','18007344667'], bg: '#004B8B' },
  { name: 'Synchrony Bank',   domain: 'synchrony.com',        prefixes: ['18666343506','18006820056','18775956461'], bg: '#00A99D' },
  { name: 'SoFi Bank',        domain: 'sofi.com',              prefixes: ['18554567634'], bg: '#6A1B9A' },
  { name: 'Barclays US',      domain: 'barclaysus.com',        prefixes: ['18887108756','18882320780'], bg: '#00AEEF' },
  { name: 'Citizens Bank',    domain: 'citizensbank.com',      prefixes: ['18009229999'], bg: '#004B8B' },
  // ── Seguros ──
  { name: 'Progressive',      domain: 'progressive.com',      prefixes: ['18004769810','18004763876','18556989171'], bg: '#003B71' },
  { name: 'Geico',            domain: 'geico.com',            prefixes: ['18004344422','18773936491','18008411587'], bg: '#2c7a3a' },
  { name: 'State Farm',       domain: 'statefarm.com',        prefixes: ['18007828332','18004823360'], bg: '#CC0000' },
  { name: 'Allstate',         domain: 'allstate.com',         prefixes: ['18778107500','18003557426','18558680677'], bg: '#004B8B' },
  { name: 'USAA',             domain: 'usaa.com',             prefixes: ['18003310500','18002318722','18005314265'], bg: '#003087' },
  { name: 'Nationwide',       domain: 'nationwide.com',       prefixes: ['18773698170','18005316300'], bg: '#003EA7' },
  { name: 'Liberty Mutual',   domain: 'libertymutual.com',    prefixes: ['18003798260','18552821765'], bg: '#004B8B' },
  // ── Telecom ──
  { name: 'AT&T',             domain: 'att.com',              prefixes: ['18003310500','18888613625','18002882020','18004814000'], bg: '#00A8E0' },
  { name: 'Verizon',          domain: 'verizon.com',          prefixes: ['18009220204','18005710194','18008117788'], bg: '#CD040B' },
  { name: 'T-Mobile',         domain: 't-mobile.com',         prefixes: ['18008662453','18668660408','18888697260'], bg: '#E20074' },
  { name: 'Comcast/Xfinity',  domain: 'xfinity.com',         prefixes: ['18003341000','18002663613','18555292150'], bg: '#0c2340' },
  { name: 'Spectrum',         domain: 'spectrum.com',         prefixes: ['18558550050','18558804084','18662433239'], bg: '#0047bb' },
  { name: 'Cox',              domain: 'cox.com',              prefixes: ['18008341998','18773001066'], bg: '#003087' },
  { name: 'Boost Mobile',     domain: 'boostmobile.com',      prefixes: ['18885319030','18778278273'], bg: '#FFC20E' },
  { name: 'MetroPCS',         domain: 'metrobyt-mobile.com',  prefixes: ['18888638786','18882633618'], bg: '#E20074' },
  // ── Tech / Servicios ──
  { name: 'Amazon',           domain: 'amazon.com',           prefixes: ['18882802187','18666546458','18443591961'], bg: '#FF9900' },
  { name: 'Apple',            domain: 'apple.com',            prefixes: ['18002752273','18009923765','18009673998'], bg: '#555555' },
  { name: 'Google',           domain: 'google.com',           prefixes: ['18552283805','18664216225','18775718031'], bg: '#4285F4' },
  { name: 'Microsoft',        domain: 'microsoft.com',        prefixes: ['18008426343','18775689212','18009360823'], bg: '#0078D4' },
  { name: 'PayPal',           domain: 'paypal.com',           prefixes: ['18888214332','18003255214','18665004527'], bg: '#003087' },
  { name: 'Netflix',          domain: 'netflix.com',          prefixes: ['18669165396','18005431888'], bg: '#E50914' },
  { name: 'Spotify',          domain: 'spotify.com',          prefixes: ['18004076734','18553180966'], bg: '#1DB954' },
  { name: 'Uber',             domain: 'uber.com',             prefixes: ['18006278920','18558659152'], bg: '#000000' },
  { name: 'Lyft',             domain: 'lyft.com',             prefixes: ['18556659532','18003374300'], bg: '#EA0B8C' },
  { name: 'Airbnb',           domain: 'airbnb.com',           prefixes: ['18554241000','18006180234'], bg: '#FF5A5F' },
  // ── Retail ──
  { name: 'Walmart',          domain: 'walmart.com',          prefixes: ['18009256278','18557256534','18006814003'], bg: '#0071CE' },
  { name: 'Target',           domain: 'target.com',           prefixes: ['18006591808','18003944842','18555196424'], bg: '#CC0000' },
  { name: 'Home Depot',       domain: 'homedepot.com',        prefixes: ['18006984466','18009301888'], bg: '#F96302' },
  { name: 'Best Buy',         domain: 'bestbuy.com',          prefixes: ['18882372790','18553455577'], bg: '#0046BE' },
  { name: 'Costco',           domain: 'costco.com',           prefixes: ['18007742678','18006077816'], bg: '#005DAA' },
  // ── Farmacéutica / Salud ──
  { name: 'CVS',              domain: 'cvs.com',              prefixes: ['18006742938','18008272121'], bg: '#CC0000' },
  { name: 'Walgreens',        domain: 'walgreens.com',        prefixes: ['18009250094','18664000296'], bg: '#E1392D' },
  { name: 'United Healthcare', domain: 'uhc.com',             prefixes: ['18662423015','18778423210','18008422737'], bg: '#007DC3' },
  { name: 'Aetna',            domain: 'aetna.com',            prefixes: ['18882321100','18006070145'], bg: '#7B2D8B' },
  { name: 'Blue Cross',       domain: 'bcbs.com',             prefixes: ['18004760450','18772589000'], bg: '#00AEEF' },
  // ── Paquetería / Logística ──
  { name: 'FedEx',            domain: 'fedex.com',            prefixes: ['18004633339','18008636329'], bg: '#4D148C' },
  { name: 'UPS',              domain: 'ups.com',              prefixes: ['18007427877','18887427848'], bg: '#351C15' },
  { name: 'USPS',             domain: 'usps.com',             prefixes: ['18002758777','18008436623'], bg: '#333366' },
  { name: 'DHL',              domain: 'dhl.com',              prefixes: ['18009255345','18555458484'], bg: '#FFCC00' },
  // ── Aerolíneas ──
  { name: 'Delta Airlines',   domain: 'delta.com',            prefixes: ['18002215488','18773728443'], bg: '#003A70' },
  { name: 'American Airlines',domain: 'aa.com',               prefixes: ['18004337300','18007383974'], bg: '#0078D2' },
  { name: 'United Airlines',  domain: 'united.com',           prefixes: ['18005642247','18665540066'], bg: '#005DAA' },
  { name: 'Southwest',        domain: 'southwest.com',        prefixes: ['18004359792','18008443247'], bg: '#304CB2' },
  // ── Gobierno ──
  { name: 'Social Security',  domain: 'ssa.gov',              prefixes: ['18007721213','18008720270'], bg: '#1A237E' },
  { name: 'IRS',              domain: 'irs.gov',              prefixes: ['18008291040','18442553625'], bg: '#004D40' },
  { name: 'Medicare',         domain: 'medicare.gov',         prefixes: ['18006334227','18774867860'], bg: '#0D47A1' },
  { name: 'Medicaid',         domain: 'medicaid.gov',         prefixes: ['18774671220'], bg: '#1565C0' },
  { name: 'Veterans Affairs', domain: 'va.gov',               prefixes: ['18004988440','18772228387'], bg: '#003087' },
];

// Mapa directo de short codes → empresa (para resolver de inmediato sin búsqueda)
const SHORT_CODE_MAP = {
  '23': 'Wells Fargo',
  '22': 'Wells Fargo',
  '24': 'Capital One',
  '25': 'Capital One',
  '20': 'Discover',
  '19': 'Key Bank',
};

function lookupCompany(number) {
  if (!number) return null;
  const clean = number.replace(/\D/g, '');

  // 0. Verificar mapa de short codes primero (resolución inmediata)
  if (SHORT_CODE_MAP[clean]) {
    const companyName = SHORT_CODE_MAP[clean];
    return COMPANIES.find(co => co.name === companyName) || null;
  }

  // 1. Match exacto o prefijo (más confiable)
  for (const co of COMPANIES) {
    for (const p of co.prefixes) {
      const cp = p.replace(/\D/g, '');
      if (clean === cp || clean.startsWith(cp)) return co;
    }
  }
  // 2. Match inverso: el prefijo conocido empieza con los dígitos del número (prefijo corto, cualquier largo)
  for (const co of COMPANIES) {
    for (const p of co.prefixes) {
      const cp = p.replace(/\D/g, '');
      if (cp.length > 0 && cp.startsWith(clean) && clean.length > 0) return co;
    }
  }
  return null;
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

/* ════════════════════════════════════════════
   PANTALLA DE REPOSO — Reloj estilo iPhone
════════════════════════════════════════════ */
function LockScreen({ balance }) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const h = (now.getHours() % 12 || 12).toString().padStart(2, '0');
  const m = now.getMinutes().toString().padStart(2, '0');
  const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const dateStr = `${DAYS[now.getDay()]}, ${MONTHS[now.getMonth()]} ${now.getDate()}`;

  return (
    <div className="cs-phone-lock">
      {/* Fondo con gradiente suave */}
      <div className="cs-phone-lock-bg" />
      <div className="cs-phone-status" aria-hidden>
        <span>{h}:{m}</span>
        <span className="cs-phone-status-icons">
          <svg viewBox="0 0 18 12" width="16" height="11"><rect x="0" y="8" width="3" height="4" rx="1" fill="currentColor"/><rect x="5" y="5" width="3" height="7" rx="1" fill="currentColor"/><rect x="10" y="2.5" width="3" height="9.5" rx="1" fill="currentColor"/><rect x="15" y="0" width="3" height="12" rx="1" fill="currentColor" opacity=".35"/></svg>
          <svg viewBox="0 0 26 12" width="24" height="11"><rect x="0.5" y="0.5" width="21" height="11" rx="3.2" fill="none" stroke="currentColor" opacity=".5"/><rect x="2" y="2" width="16" height="8" rx="2" fill="currentColor"/><rect x="23" y="4" width="2" height="4" rx="1" fill="currentColor" opacity=".5"/></svg>
        </span>
      </div>
      <div className="cs-phone-lock-date">{dateStr}</div>
      <div className="cs-phone-lock-time">{h}:{m}</div>
      <div className="cs-phone-lock-idle">
        <span className="cs-phone-idle-dot" />
        No active calls
      </div>
      {balance !== undefined && balance !== null && (
        <div className="cs-phone-lock-card">
          <span className="cs-phone-lock-card-label">Glizzy Zaza · Balance</span>
          <span className="cs-phone-lock-card-value">${Number(balance || 0).toFixed(2)}</span>
        </div>
      )}
      <div className="cs-phone-lock-bottom">
        <div className="cs-phone-lock-icon" title="Flashlight">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
        </div>
        <div className="cs-phone-lock-icon" title="Camera">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════
   PANTALLA DE LLAMADA ACTIVA
════════════════════════════════════════════ */

function CallScreen({ session, token }) {
  console.log('✓ CallScreen RENDER', session.destination);
  const [elapsed,  setElapsed]  = useState(0);
  const [logoUrl,  setLogoUrl]  = useState(null); // URL resuelta por el backend
  const [dynInfo,  setDynInfo]  = useState(null); // { company, domain } para números desconocidos

  /* Timer de duración */
  useEffect(() => {
    const start = new Date(session.created_at).getTime();
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [session.created_at]);

  /* Reset en cada nueva llamada */
  useEffect(() => {
    setLogoUrl(null);
    setDynInfo(null);
  }, [session.destination]);

  // Intenta primero con destination exacto, luego busca en SHORT_CODE_MAP
  let staticCo = lookupCompany(session.destination);
  if (!staticCo) {
    const clean = String(session.destination || '').replace(/\D/g, '');
    const companyName = SHORT_CODE_MAP[clean];
    if (companyName) {
      staticCo = COMPANIES.find(co => co.name === companyName) || null;
    }
  }
  console.log('DEBUG CallScreen:', { destination: session.destination, clean: String(session.destination || '').replace(/\D/g, ''), staticCo: staticCo?.name, username: session.username });

  /* ── Fetch logo desde el backend (paralelo, con caché 24 h) ──────────────
   * Para empresas conocidas (staticCo) usamos su domain directamente.
   * El backend prueba apple-touch-icon / Clearbit / gstatic en paralelo
   * y devuelve la primera URL que funciona.
  ─────────────────────────────────────────────────────────────────────────── */
  useEffect(() => {
    const domain = staticCo?.domain;
    if (!domain || !token) return;
    let cancelled = false;
    fetch(`${API}/billing/logo-url?domain=${encodeURIComponent(domain)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(r => (r.ok ? r.json() : null))
      .then(data => { if (!cancelled && data?.url) setLogoUrl(data.url); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [staticCo?.domain, token]);

  /* ── Lookup dinámico para números NO en la lista estática ────────────────
   * 1. Identifica empresa + domain vía DuckDuckGo (servidor)
   * 2. Luego pide logo al backend igual que para empresas conocidas
  ─────────────────────────────────────────────────────────────────────────── */
  useEffect(() => {
    if (staticCo || !session.destination || !token) return;
    const num = session.destination.replace(/\D/g, '');
    if (num.length < 7) return;
    let cancelled = false;
    fetch(`${API}/billing/phone-lookup?q=${num}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled || !data) return;
        if (data.company || data.domain) setDynInfo(data);
        if (!data.domain) return;
        // Pedir logo para el dominio descubierto
        return fetch(`${API}/billing/logo-url?domain=${encodeURIComponent(data.domain)}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
          .then(r => (r.ok ? r.json() : null))
          .then(logo => { if (!cancelled && logo?.url) setLogoUrl(logo.url); });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [session.destination, staticCo, token]);

  /* Empresa final: estática > dinámica > fallback número */
  const company = staticCo
    || (dynInfo ? {
        name:   dynInfo.company || formatPhone(session.destination),
        domain: dynInfo.domain  || null,
        bg:     '#1a237e',
      } : null);

  const bgHex      = company?.bg || '#1a237e';
  const callerName = company?.name || formatPhone(session.destination);

  return (
    <div className="cs-phone-call" style={{
      background: `linear-gradient(180deg, ${bgHex}ee 0%, ${bgHex}88 40%, #080808 100%)`
    }}>
      {/* Anillos de pulso */}
      <div className="cs-phone-ring cs-ring-a" />
      <div className="cs-phone-ring cs-ring-b" />
      <div className="cs-phone-ring cs-ring-c" />

      {/* Avatar / Logo — resuelto por el backend (apple-touch-icon/Clearbit/gstatic) */}
      <div className="cs-phone-avatar">
        {logoUrl ? (
          <img
            src={logoUrl}
            alt={callerName}
            className="cs-phone-avatar-img"
            onError={() => setLogoUrl(null)}
          />
        ) : (
          <div className="cs-phone-avatar-letter" style={{ background: bgHex }}>
            {callerName.charAt(0).toUpperCase()}
          </div>
        )}
      </div>

      {/* Info de la llamada */}
      <div className="cs-phone-caller-name">{callerName}</div>
      <div className="cs-phone-caller-number">{formatPhone(session.destination)}</div>
      <div className="cs-phone-call-status">
        {session.status === 'calling'
          ? 'Calling...'
          : elapsed < 4 ? 'Calling...' : elapsed < 8 ? 'Ringing...' : 'Active call'}
      </div>
      <div className="cs-phone-call-timer">{formatDuration(elapsed)}</div>

      {/* Badge del cliente */}
      {session.username && (
        <div className="cs-phone-user-badge">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 11, height: 11 }}><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          {session.username}
        </div>
      )}

      {/* Controles (visuales) */}
      <div className="cs-phone-controls">
        <div className="cs-phone-ctrl">
          <div className="cs-phone-ctrl-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2c0 .3-.02.6-.05.89M12 19v4M8 23h8"/></svg>
          </div>
          <span>Mute</span>
        </div>
        <div className="cs-phone-ctrl cs-phone-ctrl-end-btn">
          <div className="cs-phone-ctrl-icon" style={{ background: '#ef4444' }}>
            <svg viewBox="0 0 24 24" fill="white" style={{ width: 22, height: 22 }}><path d="M20.01 15.38c-1.23 0-2.42-.2-3.53-.56a1 1 0 0 0-1.01.24l-1.57 1.97c-2.83-1.35-5.48-3.9-6.89-6.83l1.95-1.66a1 1 0 0 0 .24-1.02A11.36 11.36 0 0 1 8.64 4c0-.55-.45-1-1-1H4.19C3.65 3 3 3.24 3 3.99 3 13.28 10.73 21 20.01 21c.71 0 .99-.63.99-1.18v-3.45c0-.55-.45-1-.99-1z"/></svg>
          </div>
          <span>End</span>
        </div>
        <div className="cs-phone-ctrl">
          <div className="cs-phone-ctrl-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
          </div>
          <span>Speaker</span>
        </div>
      </div>
    </div>
  );
}

function formatPhone(num) {
  if (!num) return '—';
  const d = num.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') return `+1 (${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}`;
  return num;
}

/* Inclina el teléfono hacia el puntero (solo mouse). Escribe --tx/--ty en el contenedor. */
function tiltPhone(e) {
  if (e.pointerType !== 'mouse') return;
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty('--tx', (((e.clientX - r.left) / r.width - 0.5) * 2).toFixed(3));
  e.currentTarget.style.setProperty('--ty', (((e.clientY - r.top) / r.height - 0.5) * 2).toFixed(3));
}
function resetPhone(e) {
  e.currentTarget.style.setProperty('--tx', 0);
  e.currentTarget.style.setProperty('--ty', 0);
}

/* ════════════════════════════════════════════
   COMPONENTE PRINCIPAL
════════════════════════════════════════════ */
const DEPTH_LAYERS = Array.from({ length: 16 }, (_, i) => i + 1);

export default function PhoneWidget({ token, balance, onLiveChange }) {
  const [sessions, setSessions] = useState([]);
  const [idx, setIdx] = useState(0);

  const fetch_ = useCallback(async () => {
    if (!token) return;
    try {
      const r = await fetch(`${API}/billing/live`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) return;
      const data = await r.json();
      setSessions(data.sessions || []);
    } catch {}
  }, [token]);

  useEffect(() => {
    fetch_();
    const t = setInterval(fetch_, 3000);
    return () => clearInterval(t);
  }, [fetch_]);

  useEffect(() => {
    if (sessions.length <= 1) { setIdx(0); return; }
    const t = setInterval(() => setIdx(i => (i + 1) % sessions.length), 7000);
    return () => clearInterval(t);
  }, [sessions.length]);

  const current = sessions[idx] || null;
  const isActive = !!current;

  /* Avisa al panel (para el estado en vivo) y lanza un aviso al terminar una llamada */
  const prevLive = useRef(null);
  useEffect(() => {
    if (onLiveChange) onLiveChange(sessions);
    if (prevLive.current && sessions.length === 0) {
      toast(`Llamada finalizada · ${formatPhone(prevLive.current.destination)}`, 'info');
    }
    prevLive.current = sessions[0] || null;
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="cs-phone-widget" onPointerMove={tiltPhone} onPointerLeave={resetPhone}>
      {/* Perspectiva 3D */}
      <div className="cs-phone-perspective">
        <div className="cs-phone-sway">
          <div className={`cs-phone-frame ${isActive ? 'cs-phone-active' : ''}`}>

            {/* Grosor del cuerpo: capas apiladas hacia atrás (se ven al inclinar) */}
            {DEPTH_LAYERS.map((n) => (
              <div key={n} className="cs-phone-layer" style={{ '--n': n }} aria-hidden />
            ))}
            <div className="cs-phone-back" aria-hidden />

            {/* Botón Action (izq arriba) */}
            <div className="cs-phone-btn-action" />
            {/* Volumen izquierda */}
            <div className="cs-phone-btn-volu" />
            <div className="cs-phone-btn-vold" />
            {/* Power derecha */}
            <div className="cs-phone-btn-pwr" />

            {/* Dynamic Island */}
            <div className={`cs-phone-island ${isActive ? 'cs-island-active' : ''}`} />

            {/* Pantalla */}
            <div className="cs-phone-screen">
              {current ? <CallScreen session={current} token={token} /> : <LockScreen balance={balance} />}
            </div>

            {/* Reflejo de cristal sobre la pantalla */}
            <div className="cs-phone-screen-glare" />
            {/* Luz especular que sigue al puntero */}
            <div className="cs-phone-light" />

            {/* Home bar */}
            <div className="cs-phone-home" />
          </div>
        </div>
        {/* Sombra de contacto sobre la superficie */}
        <div className="cs-phone-floor" aria-hidden />
      </div>

      {/* Indicadores de sesión */}
      <div className="cs-phone-footer">
        {isActive ? (
          <>
            <span className="cs-phone-live-dot" />
            <span style={{ color: '#4ade80', fontWeight: 600 }}>{sessions.length} live call{sessions.length !== 1 ? 's' : ''}</span>
            {sessions.length > 1 && (
              <span style={{ color: '#444' }}>
                &nbsp;·&nbsp;
                {sessions.map((_, i) => (
                  <span
                    key={i}
                    onClick={() => setIdx(i)}
                    style={{
                      display: 'inline-block', width: 6, height: 6, borderRadius: '50%',
                      background: i === idx ? '#f97316' : '#333',
                      margin: '0 2px', cursor: 'pointer', transition: 'background .2s',
                    }}
                  />
                ))}
              </span>
            )}
          </>
        ) : (
          <>
            <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#4ade80', boxShadow: '0 0 6px rgba(74,222,128,0.7)' }} />
            <span style={{ color: 'rgba(255,255,255,0.38)', fontWeight: 500 }}>No calls in progress</span>
          </>
        )}
      </div>
    </div>
  );
}
