import { useMemo, useState, useEffect, useRef, Fragment } from 'react';
import { API } from './api';
import PhoneWidget from './PhoneWidget';
import { PopChars, CountUp, kpiTilt } from './Fx';
import FallingLines from './FallingLines';
import { CallsChart, DayTimeline, LiveCallCard } from './Insights';
import { ToastHost, toast } from './Toasts';
import PdfEditor from './PdfEditor';

// Recarga de cuentas reseller: de $50 a $500 por operación (el servidor aplica el mismo rango).
const RESELLER_MIN_RECHARGE = 50;
const RESELLER_MAX_RECHARGE = 500;

/** USD mostrado en CDR: siempre el cobro real descontado del saldo de ese usuario (credit_used).
 *  Los argumentos extra se ignoran (se mantienen para no tocar las llamadas existentes). */
function getCdrDisplayCredit(c) {
  return Number(c.credit_used || 0);
}

/** Texto Reason alineado con el importe mostrado (mismo criterio que Credit used). */
function formatCdrBillingReason(c, displayPerMin, chargePerMin, isAdmin) {
  const shown = getCdrDisplayCredit(c, displayPerMin, chargePerMin, isAdmin);
  if (String(c.billing_plan || '').toLowerCase() === 'tornillo_v1' && c.call_id) {
    const bs = c.billable_seconds != null ? Number(c.billable_seconds) : 0;
    return `Trunk tornillo: ${bs}s contestados → $${shown.toFixed(2)}`;
  }
  if (c.call_id) {
    const bs = c.billable_seconds != null ? Number(c.billable_seconds) : 0;
    if (bs > 0 && shown >= 0) return `${bs}s facturados ($${shown.toFixed(4)})`;
    if (shown > 0) return `Cargo aplicado: $${shown.toFixed(4)}`;
    return 'Sin cargo';
  }
  return (c.notes && String(c.notes).trim()) || '—';
}

const PAGE_TITLES = {
  'dashboard': ['Dashboard', 'Así va tu cuenta hoy.'],
  'products': ['Productos', 'Lo que tienes activo en NovaDialer.'],
  'calls': ['Llamadas', 'Tus llamadas recientes y sus notas.'],
  'cdr': ['Registro CDR', 'Detalle de cada llamada y su cobro.'],
  'rates': ['Tarifas', 'Precio por minuto según el destino.'],
  'billing': ['Billing', 'Recarga saldo y revisa tus pagos.'],
  'transactions': ['Pendientes', 'Pagos, depósitos y facturas en curso.'],
  'reports': ['Reportes', 'Resumen de tu actividad.'],
  'settings': ['Settings', 'Ajustes generales de la cuenta.'],
  'tools': ['Herramientas', 'Utilidades del panel.'],
  'otp-capture': ['OTP Capture', 'Captura de códigos en tiempo real.'],
  'admin-customers': ['Clientes', 'Gestión de usuarios y saldos.'],
  'admin-cdr': ['CDR Global', 'Todas las llamadas de la plataforma.'],
  'admin-resellers': ['Resellers', 'Revendedores y sus clientes.'],
  'account-profile': ['Perfil', 'Tus datos de contacto.'],
  'account-sipdevices': ['SIP Devices', 'Dispositivos conectados a tu cuenta.'],
  'account-changepassword': ['Contraseña', 'Cambia tu contraseña de acceso.'],
  'reseller-domain': ['Domain Manager', 'Dominios SIP de tus clientes.'],
  'reseller-clients': ['Mis Clientes', 'Cuentas que administras.'],
  'reseller-calls': ['Call Logs', 'Llamadas de tus clientes.'],
};

export default function Dialer({ user, token, onLogout }) {
  const [customer, setCustomer] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState('');
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(false);
  const [kpis, setKpis] = useState({ today: 0, total: 0, pending: 0, notes: 0 });
  const [callsLoaded, setCallsLoaded] = useState(false);
  const [liveSessions, setLiveSessions] = useState([]);
  const [cdrCompact, setCdrCompact] = useState(() => {
    try { return localStorage.getItem('cs-cdr-compact') === '1'; } catch { return false; }
  });
  const prevBalance = useRef(null);
  const [filter, setFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [savingId, setSavingId] = useState(null);
  const [active, setActive] = useState('dashboard');
  const [products, setProducts] = useState([]);
  const [rates, setRates] = useState([]);
  const [ratesQ, setRatesQ] = useState('');
  const [callsPagination, setCallsPagination] = useState({ total: 0, limit: 50, page: 1 });
  const [ratesPagination, setRatesPagination] = useState({ total: 0, limit: 100, page: 1 });
  const [balance, setBalance] = useState(0);
  const [paymentProgress, setPaymentProgress] = useState(0);
  const [lastLoyaltyBonusAt, setLastLoyaltyBonusAt] = useState(null);
  const [payments, setPayments] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [topupAmount, setTopupAmount] = useState('');
  const [serverIpHint, setServerIpHint] = useState('');
  const [reportDays, setReportDays] = useState(14);
  const [callsByDay, setCallsByDay] = useState([]);
  const [settings, setSettings] = useState(null);
  const [adminCustomers, setAdminCustomers] = useState([]);
  const [adminCustomersQ, setAdminCustomersQ] = useState('');
  const [adminSelectedCustomer, setAdminSelectedCustomer] = useState(null);
  const [adminTopupAmount, setAdminTopupAmount] = useState('');
  const [adminSetBalanceExact, setAdminSetBalanceExact] = useState('');
  const [adminSetBalanceNote, setAdminSetBalanceNote] = useState('');
  const [adminStatusMsg, setAdminStatusMsg] = useState('');
  const [adminPendingDeposits, setAdminPendingDeposits] = useState([]);
  const [adminOxapayInvoices, setAdminOxapayInvoices] = useState([]);
  const [adminTrunkClients, setAdminTrunkClients] = useState([]);
  const [trunkForm, setTrunkForm] = useState({
    sip_username: 'tornillo',
    allowed_ip: '204.12.211.147',
    billing_plan: 'tornillo_v1',
    notes: 'Trunk cliente — tarifa acordada',
  });
  const [adminOutboundForm, setAdminOutboundForm] = useState({ sip_username: '', outbound_trunk: 'mystic' });
  /** Salida global: auto | mystic (solo mystic-trunk). */
  const [adminGlobalOutbound, setAdminGlobalOutbound] = useState('auto');
  const [adminGlobalOutboundBusy, setAdminGlobalOutboundBusy] = useState(false);
  const [adminGlobalOutboundMsg, setAdminGlobalOutboundMsg] = useState('');
  /** Mensaje junto al botón «Aplicar y sincronizar Asterisk» (adminStatusMsg queda más abajo en la página). */
  const [adminTrunkOutboundNotice, setAdminTrunkOutboundNotice] = useState('');
  const [adminOutboundSyncBusy, setAdminOutboundSyncBusy] = useState(false);
  const [adminCreateUser, setAdminCreateUser] = useState({ username: '', password: '', initial_balance: '' });
  const [adminCreateUserMsg, setAdminCreateUserMsg] = useState('');
  const [adminCreateUserBusy, setAdminCreateUserBusy] = useState(false);
  const [adminCreateUserBackupCode, setAdminCreateUserBackupCode] = useState(null);
  // ── Billing Fix (compensación de saldo) ───────────────────────────────────
  const [billingFixAffected, setBillingFixAffected] = useState(null);
  const [billingFixBusy, setBillingFixBusy] = useState(false);
  const [billingFixResult, setBillingFixResult] = useState(null);
  const [billingFixMsg, setBillingFixMsg] = useState('');
  // ── Resellers (admin panel) ────────────────────────────────────────────────
  const [resellers, setResellers] = useState([]);
  const [resellerMsg, setResellerMsg] = useState('');
  const [resellerForm, setResellerForm] = useState({ user_id: '', rate_usd_per_min: '0.35' });
  const [resellerCdr, setResellerCdr] = useState({ userId: null, username: '', calls: [], total: 0 });
  const [resellerBgInputs, setResellerBgInputs] = useState({}); // { [userId]: string }
  const [resellerBgMsg, setResellerBgMsg] = useState('');
  const [resellerTrunkPanelFor, setResellerTrunkPanelFor] = useState(null); // userId con el panel de trunk abierto
  const [resellerTrunkForm, setResellerTrunkForm] = useState({ host: '', port: '5060', username: '', password: '', fromuser: '', name: '' });
  const [resellerTrunkMsg, setResellerTrunkMsg] = useState('');
  const [resellerPasswordPanelFor, setResellerPasswordPanelFor] = useState(null); // userId con el panel de cambiar contraseña abierto
  const [resellerPasswordValue, setResellerPasswordValue] = useState('');
  const [resellerPasswordMsg, setResellerPasswordMsg] = useState('');
  // ── Reseller user panel ────────────────────────────────────────────────────
  const [isReseller, setIsReseller] = useState(false);
  const [resellerRate, setResellerRate] = useState(null);
  const [panelBackgroundUrl, setPanelBackgroundUrl] = useState(null);
  const [billingLoaded, setBillingLoaded] = useState(false);
  const autoRoutedRef = useRef(false);
  // ── Clientes del reseller (creados por él; saldo se transfiere desde su propio balance) ────
  const [resellerClients, setResellerClients] = useState([]);
  const [resellerClientForm, setResellerClientForm] = useState({ username: '', password: '' });
  const [resellerClientMsg, setResellerClientMsg] = useState('');
  const [resellerClientTopupFor, setResellerClientTopupFor] = useState(null); // id del cliente con el form de saldo abierto
  const [resellerClientTopupAmount, setResellerClientTopupAmount] = useState('');
  const [resellerClientEditFor, setResellerClientEditFor] = useState(null); // id del cliente con el form de edición abierto
  const [resellerClientEditForm, setResellerClientEditForm] = useState({ username: '', password: '' });
  const [resellerClientBalanceFor, setResellerClientBalanceFor] = useState(null); // id del cliente con el form de fijar saldo abierto
  const [resellerClientBalanceValue, setResellerClientBalanceValue] = useState('');
  // OTP Capture
  const [otpPhone, setOtpPhone] = useState('');
  const [otpContactName, setOtpContactName] = useState('');
  const [otpStatus, setOtpStatus] = useState('idle'); // idle | calling | waiting_code | verified | failed | expired | cancelled
  const [otpCallId, setOtpCallId] = useState(null);
  const [otpCode, setOtpCode] = useState(null);
  const [otpMsg, setOtpMsg] = useState('');
  const [otpPollingRef, setOtpPollingRef] = useState(null);
  const [otpHistory, setOtpHistory] = useState([]);
  const [otpPartialDigits, setOtpPartialDigits] = useState('');
  const [otpCountdown, setOtpCountdown] = useState(null);
  const [otpCountdownRef, setOtpCountdownRef] = useState(null);
  const [otpVoiceMsg, setOtpVoiceMsg] = useState('');
  const [otpVoiceMsgDraft, setOtpVoiceMsgDraft] = useState('');
  const [otpVoiceMsgSaving, setOtpVoiceMsgSaving] = useState(false);
  const [otpVoiceMsgNotice, setOtpVoiceMsgNotice] = useState('');
  const [sipHostInfo, setSipHostInfo] = useState({ host: '', port: '5060', protocol: 'UDP' });
  const [monthlyConsumption, setMonthlyConsumption] = useState(0);
  const [monthlyMin, setMonthlyMin] = useState(0);
  const [resellerTierInfo, setResellerTierInfo] = useState(null);
  const [totalReloadedUsd, setTotalReloadedUsd] = useState(0);

  const loadResellers = async () => {
    try {
      const r = await fetch(`${API}/csp/resellers`, { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json();
      if (d.ok) setResellers(d.resellers || []);
    } catch {}
  };

  const saveReseller = async () => {
    setResellerMsg('');
    const userId = parseInt(resellerForm.user_id, 10);
    const rate = Number(resellerForm.rate_usd_per_min);
    if (!userId || !rate) { setResellerMsg('Completa usuario y tarifa'); return; }
    try {
      const r = await fetch(`${API}/csp/resellers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, rate_usd_per_min: rate }),
      });
      const d = await r.json();
      if (d.ok) { setResellerMsg(`✅ Reseller ${d.username} configurado a $${rate}/min`); loadResellers(); setResellerForm({ user_id: '', rate_usd_per_min: '0.35' }); }
      else setResellerMsg(`❌ ${d.error}`);
    } catch { setResellerMsg('❌ Error de conexión'); }
  };

  const removeReseller = async (userId, username) => {
    if (!window.confirm(`¿Quitar tarifa reseller de ${username}? Volverá a tarifa estándar.`)) return;
    try {
      await fetch(`${API}/csp/resellers/${userId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      loadResellers();
    } catch {}
  };

  const loadResellerClients = async () => {
    try {
      const r = await fetch(`${API}/reseller-clients`, { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json();
      if (d.ok) setResellerClients(d.clients || []);
    } catch {}
  };

  const createResellerClient = async () => {
    setResellerClientMsg('');
    const username = resellerClientForm.username.trim();
    const password = resellerClientForm.password.trim();
    if (!username || !password) { setResellerClientMsg('❌ Completa usuario y contraseña'); return; }
    try {
      const r = await fetch(`${API}/reseller-clients`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const d = await r.json();
      if (d.ok) {
        setResellerClientMsg(`✅ Cliente ${d.client.username} creado`);
        setResellerClientForm({ username: '', password: '' });
        loadResellerClients();
      } else {
        setResellerClientMsg(`❌ ${d.error}`);
      }
    } catch { setResellerClientMsg('❌ Error de conexión'); }
  };

  const toggleResellerClientStatus = async (clientId, newStatus) => {
    setResellerClientMsg('');
    try {
      const r = await fetch(`${API}/reseller-clients/${clientId}/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      const d = await r.json();
      if (d.ok) {
        setResellerClientMsg(newStatus === 'suspended' ? `⛔ Cliente ${d.client.username} suspendido` : `✅ Cliente ${d.client.username} reactivado`);
        loadResellerClients();
      } else {
        setResellerClientMsg(`❌ ${d.error}`);
      }
    } catch { setResellerClientMsg('❌ Error de conexión'); }
  };

  const openResellerClientTopup = (clientId) => {
    setResellerClientEditFor(null);
    setResellerClientTopupFor(resellerClientTopupFor === clientId ? null : clientId);
    setResellerClientTopupAmount('');
    setResellerClientMsg('');
  };

  const submitResellerClientTopup = async (clientId) => {
    setResellerClientMsg('');
    const amount = Number(resellerClientTopupAmount);
    if (!amount || amount <= 0) { setResellerClientMsg('❌ Indica un monto válido'); return; }
    try {
      const r = await fetch(`${API}/reseller-clients/${clientId}/topup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount_usd: amount }),
      });
      const d = await r.json();
      if (d.ok) {
        setResellerClientMsg(`✅ $${amount.toFixed(2)} transferidos a ${d.client.username}`);
        setResellerClientTopupFor(null);
        setResellerClientTopupAmount('');
        loadResellerClients();
        loadBilling(); // refresca kpiBalance del reseller (se descontó el monto)
      } else {
        setResellerClientMsg(`❌ ${d.error}`);
      }
    } catch { setResellerClientMsg('❌ Error de conexión'); }
  };

  const openResellerClientEdit = (client) => {
    setResellerClientTopupFor(null);
    setResellerClientEditFor(resellerClientEditFor === client.id ? null : client.id);
    setResellerClientEditForm({ username: client.username, password: '' });
    setResellerClientMsg('');
  };

  const submitResellerClientEdit = async (clientId) => {
    setResellerClientMsg('');
    const username = resellerClientEditForm.username.trim();
    const password = resellerClientEditForm.password.trim();
    if (!username && !password) { setResellerClientMsg('❌ Cambia el usuario y/o la contraseña'); return; }
    try {
      const body = {};
      if (username) body.username = username;
      if (password) body.password = password;
      const r = await fetch(`${API}/reseller-clients/${clientId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (d.ok) {
        setResellerClientMsg(`✅ Cliente ${d.client.username} actualizado`);
        setResellerClientEditFor(null);
        loadResellerClients();
      } else {
        setResellerClientMsg(`❌ ${d.error}`);
      }
    } catch { setResellerClientMsg('❌ Error de conexión'); }
  };

  const openResellerClientBalance = (client) => {
    setResellerClientTopupFor(null);
    setResellerClientEditFor(null);
    setResellerClientBalanceFor(resellerClientBalanceFor === client.id ? null : client.id);
    setResellerClientBalanceValue(Number(client.balance_usd || 0).toFixed(2));
    setResellerClientMsg('');
  };

  const submitResellerClientBalance = async (clientId) => {
    setResellerClientMsg('');
    const balance = Number(resellerClientBalanceValue);
    if (!Number.isFinite(balance) || balance < 0) { setResellerClientMsg('❌ Indica un saldo válido (≥ 0)'); return; }
    try {
      const r = await fetch(`${API}/reseller-clients/${clientId}/balance`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ balance_usd: balance }),
      });
      const d = await r.json();
      if (d.ok) {
        setResellerClientMsg(`✅ Saldo de ${d.client.username} fijado en $${Number(d.new_balance_usd).toFixed(2)}`);
        setResellerClientBalanceFor(null);
        loadResellerClients();
        loadBilling(); // refresca kpiBalance del reseller
      } else {
        setResellerClientMsg(`❌ ${d.error}`);
      }
    } catch { setResellerClientMsg('❌ Error de conexión'); }
  };

  const saveResellerBackground = async (userId) => {
    setResellerBgMsg('');
    const url = (resellerBgInputs[userId] ?? '').trim();
    try {
      const r = await fetch(`${API}/csp/resellers/${userId}/background`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ background_url: url }),
      });
      const d = await r.json();
      if (d.ok) { setResellerBgMsg('✅ Fondo actualizado'); loadResellers(); }
      else setResellerBgMsg(`❌ ${d.error}`);
    } catch { setResellerBgMsg('❌ Error de conexión'); }
  };

  const openResellerTrunkPanel = (r) => {
    if (resellerTrunkPanelFor === r.id) { setResellerTrunkPanelFor(null); return; }
    setResellerTrunkMsg('');
    setResellerTrunkForm({
      host: r.reseller_trunk_host || '',
      port: r.reseller_trunk_port || '5060',
      username: r.reseller_trunk_username || '',
      password: '',
      fromuser: r.reseller_trunk_fromuser || '',
      name: r.reseller_trunk_name || '',
    });
    setResellerTrunkPanelFor(r.id);
  };

  const saveResellerTrunk = async (userId, payload) => {
    setResellerTrunkMsg('');
    try {
      const r = await fetch(`${API}/csp/resellers/${userId}/trunk`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? resellerTrunkForm),
      });
      const d = await r.json();
      if (d.ok) {
        setResellerTrunkMsg(d.cleared ? '✅ Trunk quitado — vuelve al trunk global' : '✅ Trunk guardado y sincronizado con Asterisk');
        loadResellers();
      } else {
        setResellerTrunkMsg(`❌ ${d.error}`);
      }
    } catch { setResellerTrunkMsg('❌ Error de conexión'); }
  };

  const clearResellerTrunk = async (userId) => {
    if (!window.confirm('¿Quitar el trunk custom? Este reseller y sus clientes volverán a usar el trunk global.')) return;
    const emptyForm = { host: '', port: '5060', username: '', password: '', fromuser: '', name: '' };
    setResellerTrunkForm(emptyForm);
    await saveResellerTrunk(userId, emptyForm);
  };

  const openResellerPasswordPanel = (userId) => {
    setResellerPasswordMsg('');
    setResellerPasswordValue('');
    setResellerPasswordPanelFor(resellerPasswordPanelFor === userId ? null : userId);
  };

  const saveResellerPassword = async (userId, username) => {
    setResellerPasswordMsg('');
    const password = resellerPasswordValue.trim();
    if (!password || password.length < 6) {
      setResellerPasswordMsg('❌ La contraseña debe tener al menos 6 caracteres');
      return;
    }
    try {
      const r = await fetch(`${API}/csp/customers/${userId}/password`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const d = await r.json();
      if (d.ok) {
        setResellerPasswordMsg(`✅ Contraseña de ${username} actualizada`);
        setResellerPasswordValue('');
        setTimeout(() => setResellerPasswordPanelFor(null), 1200);
      } else {
        setResellerPasswordMsg(`❌ ${d.error}`);
      }
    } catch { setResellerPasswordMsg('❌ Error de conexión'); }
  };

  const loadResellerCdr = async (userId, username) => {
    try {
      const r = await fetch(`${API}/csp/resellers/${userId}/calls?limit=50`, { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json();
      if (d.ok) setResellerCdr({ userId, username, calls: d.calls, total: d.total });
    } catch {}
  };

  /** Trunk switcher: proveedor SIP de salida */
  const [sipProvider, setSipProvider] = useState({ host: '', port: '5060', username: '', password: '', fromuser: '', name: '', register: 'true' });
  const [sipProviderMsg, setSipProviderMsg] = useState('');
  const [sipProviderBusy, setSipProviderBusy] = useState(false);
  const [sipProviderShowPass, setSipProviderShowPass] = useState(false);
  const [showCryptoManual, setShowCryptoManual] = useState(false);
  const [cryptoWallets, setCryptoWallets] = useState([]);
  const [selectedCryptoWallet, setSelectedCryptoWallet] = useState(null);
  const [manualDepositCurrency, setManualDepositCurrency] = useState('');
  const [manualDepositTxHash, setManualDepositTxHash] = useState('');
  const [manualDepositSending, setManualDepositSending] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [profileData, setProfileData] = useState(null);
  const [sipDevices, setSipDevices] = useState([]);
  const [sipForm, setSipForm] = useState({ name: '', sip_username: '', sip_server: '', sip_password: '' });
  const [changePw, setChangePw] = useState({ current: '', new: '', confirm: '' });
  const [accountMsg, setAccountMsg] = useState('');
  const [sipQ, setSipQ] = useState('');
  const [sipSelected, setSipSelected] = useState({});
  const [sipModalOpen, setSipModalOpen] = useState(false);
  const [sipEditing, setSipEditing] = useState(null);
  const [sipEdit, setSipEdit] = useState({
    sip_username: '',
    sip_password: '',
    caller_name: '',
    caller_number: '',
    status: true,
    voicemail: true,
    mail_to: '',
    attach_file: true,
    local_after_email: true,
    send_all_message: true,
    sip_server: '',
    code: '',
  });
  const [profileForm, setProfileForm] = useState({
    account_number: '', company: '', first_name: '', last_name: '', telephone1: '', telephone2: '',
    email: '', address1: '', address2: '', city: '', province_state: '', zip_postal_code: '', country: '', timezone: '', fax_number: '',
  });
  const [profileSaving, setProfileSaving] = useState(false);
  const [oxaPayRedirecting, setOxaPayRedirecting] = useState(false);
  const [firstRechargeDeadline, setFirstRechargeDeadline] = useState(null);
  const [countdownText, setCountdownText] = useState('');
  const [oxaPayUrl, setOxaPayUrl] = useState(null);
  /** display=comercial, charge=cobro real llamadas, provider=costo proveedor (admin) */
  const [billingRates, setBillingRates] = useState({ display: null, charge: null, provider: null });

  /* ── NUEVO: Estados para Bombardeo GovDelivery ── */
  const [govEmail, setGovEmail] = useState('');
  const [govIterations, setGovIterations] = useState(5);
  const [govStatus, setGovStatus] = useState('');
  const [govLoading, setGovLoading] = useState(false);

  // CDR Global Admin
  const [adminCdrRows, setAdminCdrRows]       = useState([]);
  const [adminCdrTotal, setAdminCdrTotal]     = useState(0);
  const [adminCdrLoading, setAdminCdrLoading] = useState(false);
  const [adminCdrPage, setAdminCdrPage]       = useState(1);
  const [adminCdrUser, setAdminCdrUser]       = useState('');
  const [adminCdrDest, setAdminCdrDest]       = useState('');
  const [adminCdrDays, setAdminCdrDays]       = useState('');
  const [adminCdrError, setAdminCdrError]     = useState('');
  const ADMIN_CDR_LIMIT = 100;

  const handleGovBombardeo = async () => {
    if (!govEmail.trim()) {
      setGovStatus('Introduce un correo válido.');
      return;
    }
    if (!govIterations || govIterations < 1) {
      setGovStatus('Las iteraciones deben ser al menos 1.');
      return;
    }
    setGovStatus('');
    setGovLoading(true);
    try {
      const res = await fetch(`${API}/tools/run-task`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ target: govEmail.trim(), iterations: Number(govIterations) }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setGovStatus(`✅ ${data.message || 'Tarea iniciada correctamente.'}`);
      } else {
        setGovStatus(`❌ ${data.message || data.error || 'Error al iniciar la tarea.'}`);
      }
    } catch {
      setGovStatus('❌ Error de conexión al iniciar la tarea.');
    } finally {
      setGovLoading(false);
    }
  };
  /* ── FIN NUEVO ── */

  const loadCalls = (page = 1, limit = 200) => {
    fetch(`${API}/calls?page=${page}&limit=${limit}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((data) => {
        if (!data.ok) return;
        const list = data.calls || [];
        setCalls(list);
        setCallsLoaded(true);
        const pag = data.pagination || {};
        setCallsPagination({ total: pag.total ?? list.length, limit: pag.limit ?? limit, page: pag.page ?? page });
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        const today = list.filter((c) => new Date(c.created_at) >= startOfDay).length;
        const totalFromPag = pag.total ?? list.length;
        const pending = list.filter((c) => (c.status || '').toLowerCase().includes('nueva')).length;
        const notesCount = list.filter((c) => (c.notes || '').trim().length > 0).length;
        setKpis({ today, total: totalFromPag, pending, notes: notesCount });
      })
      .catch(() => { setCalls([]); setCallsLoaded(true); });
  };

  const loadAdminCdr = (page = 1, overrideUser, overrideDest, overrideDays) => {
    setAdminCdrLoading(true);
    setAdminCdrError('');
    const u = overrideUser !== undefined ? overrideUser : adminCdrUser;
    const d = overrideDest !== undefined ? overrideDest : adminCdrDest;
    const dy = overrideDays !== undefined ? overrideDays : adminCdrDays;
    const params = new URLSearchParams({
      limit: ADMIN_CDR_LIMIT,
      offset: (page - 1) * ADMIN_CDR_LIMIT,
      ...(u.trim() ? { user: u.trim() } : {}),
      ...(d.trim() ? { dest: d.trim() } : {}),
      ...(dy ? { days: dy } : {}),
    });
    fetch(`${API}/csp/calls?${params}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.ok) {
          setAdminCdrError(`Error ${r.status}: ${data.error || data.message || 'Error del servidor'}`);
          return;
        }
        setAdminCdrRows(data.rows || []);
        setAdminCdrTotal(data.total || 0);
        setAdminCdrPage(page);
      })
      .catch((err) => setAdminCdrError(`Error de conexión: ${err.message}`))
      .finally(() => setAdminCdrLoading(false));
  };

  const cdrDisplayMin = billingRates.display ?? 0.38;
  const cdrChargeMin = billingRates.charge ?? 0.6;
  // Encargado (MANAGER_USERS en el servidor): ve Clientes y CDR, sin trunk, proveedor ni resellers.
  const isManager = user?.isManager === true;
  const isStaff = user?.isAdmin === true || isManager;

  const filteredCalls = calls
    .filter((c) => {
      const q = filter.trim().toLowerCase();
      if (!q) return true;
      return (
        String(c.customer || '').toLowerCase().includes(q) ||
        String(c.caller_id || '').toLowerCase().includes(q) ||
        String(c.phone || '').toLowerCase().includes(q) ||
        String(c.notes || '').toLowerCase().includes(q) ||
        String(formatCdrBillingReason(c, cdrDisplayMin, cdrChargeMin, user?.isAdmin)).toLowerCase().includes(q) ||
        String(getCdrDisplayCredit(c, cdrDisplayMin, cdrChargeMin, user?.isAdmin)).includes(q) ||
        String(c.status || '').toLowerCase().includes(q)
      );
    })
    .filter((c) => {
      if (statusFilter === 'all') return true;
      return String(c.status || '').toLowerCase() === statusFilter;
    });

  const updateCall = async (id, patch) => {
    setSavingId(id);
    try {
      const res = await fetch(`${API}/calls/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setStatus(data.message || 'No se pudo actualizar');
        return;
      }
      setCalls((prev) => prev.map((c) => (c.id === id ? data.call : c)));
    } catch {
      setStatus('Error de conexión');
    } finally {
      setSavingId(null);
    }
  };

  useEffect(() => {
    loadCalls();
  }, [token]);

  useEffect(() => {
    loadBilling();
    loadProducts();
  }, [token]);

  const apiGet = (path) =>
    fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());

  const loadProducts = async () => {
    const data = await apiGet('/products').catch(() => ({ ok: false }));
    if (data.ok) setProducts(data.products || []);
  };

  const loadRates = async (q = '', page = 1, limit = 200) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    params.set('page', String(page));
    params.set('limit', String(limit));
    const data = await apiGet(`/rates?${params}`).catch(() => ({ ok: false }));
    if (data.ok) {
      setRates(data.rates || []);
      const pag = data.pagination || {};
      setRatesPagination({ total: pag.total ?? (data.rates || []).length, limit: pag.limit ?? limit, page: pag.page ?? page });
    }
  };

  const loadBilling = async () => {
    const b = await apiGet('/billing/balance').catch(() => ({ ok: false }));
    const p = await apiGet('/billing/payments').catch(() => ({ ok: false }));
    if (b.ok) {
      setBalance(Number(b.balance_usd || 0));
      setPaymentProgress(Number(b.payment_progress ?? 0));
      setLastLoyaltyBonusAt(b.last_loyalty_bonus_at || null);
      setBillingRates({
        display: b.display_rate_usd_per_min != null ? Number(b.display_rate_usd_per_min) : null,
        charge: b.charge_rate_usd_per_min != null ? Number(b.charge_rate_usd_per_min) : null,
        provider: b.provider_cost_usd_per_min != null ? Number(b.provider_cost_usd_per_min) : null,
      });
      if (b.has_first_recharge === false && b.first_recharge_deadline) {
        setFirstRechargeDeadline(b.first_recharge_deadline);
      } else {
        setFirstRechargeDeadline(null);
      }
      setIsReseller(b.is_reseller === true);
      if (b.reseller_rate_usd_per_min != null) setResellerRate(Number(b.reseller_rate_usd_per_min));
      if (b.sip_host) setSipHostInfo({ host: b.sip_host, port: b.sip_port || '5060', protocol: b.sip_protocol || 'UDP' });
      if (b.monthly_consumption_usd != null) setMonthlyConsumption(Number(b.monthly_consumption_usd));
      if (b.monthly_min_usd != null) setMonthlyMin(Number(b.monthly_min_usd));
      if (b.reseller_tier) setResellerTierInfo(b.reseller_tier);
      if (b.total_reloaded_usd != null) setTotalReloadedUsd(Number(b.total_reloaded_usd));
      setPanelBackgroundUrl(b.background_url || null);
      if (!autoRoutedRef.current) {
        autoRoutedRef.current = true;
        if (b.is_reseller === true && !user?.isAdmin) {
          setActive('reseller-dashboard');
        }
      }
    }
    if (p.ok) setPayments(p.payments || []);
    setBillingLoaded(true);
  };

  const loadTransactions = async () => {
    const data = await apiGet('/billing/transactions').catch(() => ({ ok: false }));
    if (data.ok) setTransactions(data.transactions || []);
  };

  const startOxaPayTopup = async () => {
    const amt = Number(topupAmount);
    if (!amt || amt <= 0) {
      setStatus('Pon un monto válido.');
      return;
    }
    // Resellers: de $50 a $500
    if (isReseller && !user?.isAdmin) {
      if (amt < RESELLER_MIN_RECHARGE) {
        setStatus(`Monto mínimo de recarga para tu cuenta es $${RESELLER_MIN_RECHARGE.toFixed(2)} USD.`);
        return;
      }
      if (amt > RESELLER_MAX_RECHARGE) {
        setStatus(`Monto máximo de recarga por operación es $${RESELLER_MAX_RECHARGE.toFixed(2)} USD.`);
        return;
      }
    }
    setStatus('');
    setOxaPayUrl(null);
    setOxaPayRedirecting(true);
    try {
      const res = await fetch(`${API}/billing/oxapay/invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount_usd: amt }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setOxaPayRedirecting(false);
        const msg = data.message || 'No se pudo crear el pago';
        const hint = /invalid|api key|key|ip|merchant/i.test(msg)
          ? ' Usa Recarga manual mientras configuras OxaPay.'
          : '';
        setStatus(msg + hint);
        return;
      }
      setOxaPayUrl(data.payment_url);
      setOxaPayRedirecting(false);
    } catch {
      setOxaPayRedirecting(false);
      setStatus('Error de conexión. Usa Recarga manual si hace falta.');
    }
  };

  const loadCryptoWallets = async () => {
    const data = await apiGet('/billing/crypto-wallets').catch(() => ({ ok: false }));
    if (data.ok) setCryptoWallets(data.wallets || []);
  };

  // ── OTP CAPTURE ─────────────────────────────────────────────────────────────
  const otpAddHistory = (msg, type = 'info') => {
    const ts = new Date().toLocaleTimeString();
    setOtpHistory(prev => [{ ts, msg, type }, ...prev].slice(0, 50));
  };

  const otpStopPolling = (ref) => {
    const id = ref ?? otpPollingRef;
    if (id) { clearInterval(id); setOtpPollingRef(null); }
  };

  const otpStartPolling = (phone) => {
    let lastStatus = null;
    let lastPartial = '';
    const id = setInterval(async () => {
      try {
        const res = await fetch(`${API}/otp/status/${encodeURIComponent(phone)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (!data) return;
        const s = data.status || 'unknown';
        setOtpStatus(s);
        // Un estado vacío (reintento, rellamada, fin) no borra lo ya marcado
        if (data.partialDigits) setOtpPartialDigits(data.partialDigits);

        // Historial: solo registrar cuando el estado realmente cambia (evita spam con polling rápido)
        if (s !== lastStatus) {
          const liveMsgs = {
            ringing:      '🔔 Timbrando...',
            answered:     '🗣️ El cliente contestó — reproduciendo mensaje...',
            waiting_code: '⌨️ Esperando que el cliente marque el código...',
            thinking:     '🤔 Verificando código ingresado...',
            retrying:     '🔁 Código incorrecto — pidiendo reintento...',
            hangup:       '📵 El cliente colgó la llamada.',
            verified:     '✅ Código verificado correctamente.',
            failed:       '❌ Código incorrecto o llamada no contestada.',
            expired:      '⏱ Verificación expirada sin respuesta.',
            cancelled:    '🚫 Verificación cancelada.',
            error:        '⚠️ Error en el servidor OTP.',
          };
          if (liveMsgs[s]) {
            const type = ['verified'].includes(s) ? 'success'
              : ['failed', 'expired', 'error'].includes(s) ? 'error'
              : ['retrying', 'hangup', 'cancelled'].includes(s) ? 'warn'
              : 'info';
            otpAddHistory(liveMsgs[s], type);
          }
          lastStatus = s;
        }

        // Dígitos parciales: registrar cada vez que avanzan (feedback visual en tiempo real)
        if (data.partialDigits && data.partialDigits !== lastPartial && data.partialDigits.length > lastPartial.length) {
          otpAddHistory(`⌨️ Marcando: ${data.partialDigits.padEnd(data.digitsTotal || 6, '•')}`, 'info');
          lastPartial = data.partialDigits;
        }
        if (!data.partialDigits) lastPartial = '';

        // Estados terminales: dejar de hacer polling
        if (['verified', 'failed', 'expired', 'cancelled', 'error', 'hangup'].includes(s)) {
          clearInterval(id);
          setOtpPollingRef(null);
          setOtpCountdown(null);
        }
        if (data.otpCode) {
          setOtpMsg(`Código capturado: ${data.otpCode}`);
          otpAddHistory(`Código recibido: ${data.otpCode}`, 'success');
        }
      } catch {}
    }, 800);
    setOtpPollingRef(id);
  };

  const otpSend = async () => {
    const phone = otpPhone.trim();
    if (!phone) { setOtpMsg('Ingresa un número de teléfono.'); return; }
    if (!/^\+\d{7,15}$/.test(phone)) {
      setOtpMsg('Formato inválido. Usa E.164 (ej: +50212345678).');
      return;
    }
    otpStopPolling();
    setOtpStatus('calling');
    setOtpCallId(null);
    setOtpMsg('');
    setOtpPartialDigits('');
    otpAddHistory(`📞 Iniciando verificación → ${phone}`, 'info');
    try {
      const res = await fetch(`${API}/otp/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ phone }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setOtpStatus('waiting_code');
        setOtpMsg('Ya hay una verificación activa para este número.');
        otpAddHistory(`⚠️ Verificación ya activa para ${phone}`, 'warn');
        otpStartPolling(phone);
        return;
      }
      if (!res.ok || !data.success) {
        setOtpStatus('failed');
        const errMsg = data.message || data.error || 'Error al iniciar verificación';
        setOtpMsg(errMsg);
        otpAddHistory(`❌ Error: ${errMsg}`, 'error');
        return;
      }
      setOtpCallId(data.callId || null);
      setOtpCode(data.code || null);
      setOtpStatus('waiting_code');
      otpAddHistory(`📲 Llamada iniciada — esperando código del cliente...`, 'info');
      // Countdown timer (300s default)
      if (otpCountdownRef) clearInterval(otpCountdownRef);
      setOtpCountdown(300);
      const cdId = setInterval(() => {
        setOtpCountdown(prev => {
          if (prev === null || prev <= 1) { clearInterval(cdId); return 0; }
          return prev - 1;
        });
      }, 1000);
      setOtpCountdownRef(cdId);
      otpStartPolling(phone);
    } catch (e) {
      setOtpStatus('failed');
      setOtpMsg('Error de conexión con el servidor OTP.');
      otpAddHistory('❌ Error de conexión', 'error');
    }
  };

  const otpCancel = async () => {
    const phone = otpPhone.trim();
    otpStopPolling();
    if (otpCountdownRef) { clearInterval(otpCountdownRef); setOtpCountdownRef(null); }
    setOtpCountdown(null);
    setOtpStatus('cancelled');
    otpAddHistory(`🚫 Cancelado por el agente → ${phone}`, 'warn');
    try {
      await fetch(`${API}/otp/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ phone }),
      });
    } catch {}
  };

  const otpReset = () => {
    otpStopPolling();
    if (otpCountdownRef) { clearInterval(otpCountdownRef); setOtpCountdownRef(null); }
    setOtpCountdown(null);
    setOtpStatus('idle');
    setOtpMsg('');
    setOtpCallId(null);
    setOtpCode(null);
    setOtpPartialDigits('');
  };

  // ── Mensaje de voz OTP (solo admin) ─────────────────────────────────────────
  const otpVoiceMsgLoad = async () => {
    try {
      const r = await fetch(`${API}/csp/settings/otp-voice-message`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await r.json();
      if (data?.ok) {
        setOtpVoiceMsg(data.otp_voice_message || '');
        setOtpVoiceMsgDraft(data.otp_voice_message || '');
      }
    } catch {}
  };

  const otpVoiceMsgSave = async () => {
    setOtpVoiceMsgSaving(true);
    setOtpVoiceMsgNotice('');
    try {
      const r = await fetch(`${API}/csp/settings/otp-voice-message`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ otp_voice_message: otpVoiceMsgDraft }),
      });
      const data = await r.json();
      if (data?.ok) {
        setOtpVoiceMsg(data.otp_voice_message || '');
        setOtpVoiceMsgDraft(data.otp_voice_message || '');
        setOtpVoiceMsgNotice('✅ Guardado — se usará en la próxima llamada');
      } else {
        setOtpVoiceMsgNotice(`❌ ${data?.error || 'Error al guardar'}`);
      }
    } catch {
      setOtpVoiceMsgNotice('❌ Error de conexión al guardar');
    } finally {
      setOtpVoiceMsgSaving(false);
      setTimeout(() => setOtpVoiceMsgNotice(''), 4000);
    }
  };
  // ── FIN OTP CAPTURE ──────────────────────────────────────────────────────────

  const submitManualDeposit = async () => {
    const amt = Number(topupAmount);
    if (!amt || amt <= 0) {
      setStatus('Pon un monto válido (USD).');
      return;
    }
    // Resellers: de $50 a $500
    if (isReseller && !user?.isAdmin) {
      if (amt < RESELLER_MIN_RECHARGE) {
        setStatus(`Monto mínimo de recarga para tu cuenta es $${RESELLER_MIN_RECHARGE.toFixed(2)} USD.`);
        return;
      }
      if (amt > RESELLER_MAX_RECHARGE) {
        setStatus(`Monto máximo de recarga por operación es $${RESELLER_MAX_RECHARGE.toFixed(2)} USD.`);
        return;
      }
    }
    if (!manualDepositCurrency) {
      setStatus('Selecciona la moneda/red con la que pagaste.');
      return;
    }
    const hashTrim = (manualDepositTxHash || '').trim();
    if (!hashTrim) {
      setStatus('El hash de la transacción (TX Hash) es obligatorio. Cópialo desde Binance o tu wallet para rastrear el pago.');
      return;
    }
    setStatus('');
    setManualDepositSending(true);
    try {
      const res = await fetch(`${API}/billing/manual-deposit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          amount_usd: amt,
          currency: manualDepositCurrency,
          tx_hash: hashTrim,
          network: selectedCryptoWallet?.network ?? cryptoWallets.find((w) => w.currency === manualDepositCurrency)?.network,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setStatus(data.message || 'Error al registrar');
        return;
      }
      setStatus(data.message || 'Registrado. Rastrearemos la transacción; al confirmarse en la red se acreditará el monto automáticamente.');
      setManualDepositTxHash('');
      setManualDepositSending(false);
    } catch {
      setStatus('Error de conexión.');
      setManualDepositSending(false);
    }
  };

  const copyToClipboard = (text) => {
    navigator.clipboard?.writeText(text).then(() => setStatus('Dirección copiada')).catch(() => {});
  };

  const fetchServerIp = async () => {
    setServerIpHint('...');
    try {
      const res = await fetch(`${API}/billing/oxapay/server-ip`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (data.ok && data.ip) setServerIpHint(`IP del servidor: ${data.ip} — Añádela en OxaPay → Settings → API → Allowed IPs`);
      else setServerIpHint(data.hint || 'No se pudo obtener la IP');
    } catch {
      setServerIpHint('Error al obtener la IP');
    }
  };

  const loadReports = async () => {
    const data = await apiGet(`/reports/calls-by-day?days=${reportDays}`).catch(() => ({ ok: false }));
    if (data.ok) setCallsByDay(data.rows || []);
  };

  const loadSettings = async () => {
    const data = await apiGet('/settings').catch(() => ({ ok: false }));
    if (data.ok) setSettings(data.settings || null);
  };

  const loadAdminCustomers = async () => {
    setAdminStatusMsg('');
    const qs = adminCustomersQ ? `?q=${encodeURIComponent(adminCustomersQ)}` : '';
    const data = await apiGet(`/csp/customers${qs}`).catch(() => ({ ok: false }));
    if (data.ok) {
      setAdminCustomers(data.customers || []);
    } else {
      setAdminCustomers([]);
      if (data.error) setAdminStatusMsg(data.error);
    }
  };

  const adminHandleCreateUser = async (e) => {
    e?.preventDefault();
    const { username, password, initial_balance } = adminCreateUser;
    if (!username.trim() || !password.trim()) {
      setAdminCreateUserMsg('Usuario y contraseña son obligatorios.');
      return;
    }
    setAdminCreateUserBusy(true);
    setAdminCreateUserMsg('');
    setAdminCreateUserBackupCode(null);
    try {
      const res = await fetch(`${API}/csp/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ username: username.trim(), password: password.trim(), initial_balance: Number(initial_balance) || 0 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdminCreateUserMsg(data.error || data.message || 'Error al crear usuario.');
      } else {
        setAdminCreateUserMsg(`✓ Cuenta "${data.user.username}" creada correctamente.`);
        setAdminCreateUserBackupCode(data.backupCode || null);
        setAdminCreateUser({ username: '', password: '', initial_balance: '' });
        loadAdminCustomers();
      }
    } catch {
      setAdminCreateUserMsg('Error de conexión.');
    } finally {
      setAdminCreateUserBusy(false);
    }
  };

  const loadAdminPendingDeposits = async () => {
    const data = await apiGet('/csp/pending-deposits').catch(() => ({ ok: false }));
    if (data.ok) setAdminPendingDeposits(data.deposits || []);
  };

  const confirmPendingDeposit = async (id) => {
    try {
      const res = await fetch(`${API}/csp/pending-deposits/${id}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatusMsg(data.error || 'No se pudo confirmar');
        return;
      }
      setAdminStatusMsg('Saldo abonado correctamente.');
      await loadAdminPendingDeposits();
      await loadAdminCustomers();
    } catch {
      setAdminStatusMsg('Error de conexión.');
    }
  };

  const loadAdminOxapayInvoices = async () => {
    const data = await apiGet('/csp/oxapay-invoices').catch(() => ({ ok: false }));
    if (data.ok) setAdminOxapayInvoices(data.invoices || []);
  };

  const loadAdminTrunkClients = async () => {
    const data = await apiGet('/csp/sip-trunk-clients').catch(() => ({ ok: false }));
    if (data.ok) setAdminTrunkClients(data.clients || []);
  };

  const adminSaveTrunkClient = async () => {
    setAdminStatusMsg('');
    try {
      const res = await fetch(`${API}/csp/sip-trunk-clients`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          sip_username: trunkForm.sip_username,
          allowed_ip: trunkForm.allowed_ip || null,
          billing_plan: trunkForm.billing_plan || 'tornillo_v1',
          notes: trunkForm.notes || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatusMsg(data.error || 'No se pudo guardar el trunk');
        return;
      }
      setAdminStatusMsg('Trunk SIP guardado y activo.');
      await loadAdminTrunkClients();
    } catch {
      setAdminStatusMsg('Error de conexión.');
    }
  };

  const adminOutboundNoticeClass = (msg) => {
    const s = String(msg || '').toLowerCase();
    return s.includes('error') ||
      s.includes('no se pudo') ||
      s.includes('indica el sip') ||
      s.includes('no se envió') ||
      s.includes('error al sincronizar')
      ? 'cs-msg-err'
      : 'cs-msg-ok';
  };

  const loadGlobalOutbound = async () => {
    try {
      const res = await fetch(`${API}/csp/settings/global-outbound`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.global_outbound_trunk) {
        setAdminGlobalOutbound(String(data.global_outbound_trunk));
      }
    } catch {
      /* silencioso */
    }
  };

  const loadSipProvider = async () => {
    try {
      const res = await fetch(`${API}/csp/trunk`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.trunk) {
        setSipProvider({
          host: data.trunk.host || '',
          port: data.trunk.port || '5060',
          username: data.trunk.username || '',
          password: '',
          fromuser: data.trunk.fromuser || '',
          name: data.trunk.name || '',
          register: String(data.trunk.register ?? 'true'),
        });
      }
    } catch { /* silencioso */ }
  };

  const saveSipProvider = async () => {
    setSipProviderMsg('');
    if (!sipProvider.host.trim() || !sipProvider.username.trim()) {
      setSipProviderMsg('Host y usuario son obligatorios.');
      return;
    }
    setSipProviderBusy(true);
    try {
      const res = await fetch(`${API}/csp/trunk`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(sipProvider),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) { setSipProviderMsg(data.error || 'Error al guardar'); return; }
      const as = data.asterisk_sync;
      let line = `Proveedor actualizado: ${data.trunk?.host || sipProvider.host}. Asterisk sincronizado.`;
      if (as?.skipped) line = `Guardado en DB, pero NO se sincronizó el VPS: ${as.reason || 'configura ASTERISK_SYNC_URL'}`;
      else if (as && !as.ok) line = `Guardado; error al sincronizar con VPS${as.httpStatus ? ` (HTTP ${as.httpStatus})` : ''}: ${as.detail || ''}`.trim();
      setSipProviderMsg(line);
      setSipProvider(p => ({ ...p, password: '' }));
    } catch { setSipProviderMsg('Error de conexión.'); }
    finally { setSipProviderBusy(false); }
  };

  const testSipProvider = async () => {
    setSipProviderMsg('');
    setSipProviderBusy(true);
    try {
      const res = await fetch(`${API}/csp/trunk/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(sipProvider),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) { setSipProviderMsg(data.error || 'Error al probar'); return; }
      const as = data.asterisk_sync;
      let line = `Test enviado al VPS: ${data.host || sipProvider.host}.`;
      if (as?.skipped) line = `VPS no configurado (${as.reason || 'ASTERISK_SYNC_URL ausente'}). Guarda para persistir en DB.`;
      else if (as && !as.ok) line = `Error al enviar test al VPS: ${as.detail || ''}`.trim();
      else line = `Test OK — VPS respondió correctamente con ${data.host || sipProvider.host}.`;
      setSipProviderMsg(line);
    } catch { setSipProviderMsg('Error de conexión.'); }
    finally { setSipProviderBusy(false); }
  };

  const adminSaveGlobalOutbound = async (mode) => {
    setAdminGlobalOutboundMsg('');
    setAdminStatusMsg('');
    setAdminGlobalOutboundBusy(true);
    try {
      const res = await fetch(`${API}/csp/settings/global-outbound`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ global_outbound_trunk: mode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const err = data.error || 'No se pudo guardar la salida global';
        setAdminGlobalOutboundMsg(err);
        setAdminStatusMsg(err);
        return;
      }
      setAdminGlobalOutbound(data.global_outbound_trunk || mode);
      const as = data.asterisk_sync;
      let line = 'Salida global actualizada. Asterisk sincronizado.';
      if (as?.skipped) {
        line = `Ajuste guardado, pero NO se envió sync al VPS: ${as.reason || 'sin motivo'} Configura ASTERISK_SYNC_URL y ASTERISK_SYNC_SECRET.`;
      } else if (as && !as.ok) {
        line = `Ajuste guardado; error al sincronizar con Asterisk${as.httpStatus != null ? ` (HTTP ${as.httpStatus})` : ''}. ${as.detail || ''}`.trim();
      }
      setAdminGlobalOutboundMsg(line);
      setAdminStatusMsg(line);
    } catch {
      const err = 'Error de conexión.';
      setAdminGlobalOutboundMsg(err);
      setAdminStatusMsg(err);
    } finally {
      setAdminGlobalOutboundBusy(false);
    }
  };

  const adminSaveOutboundTrunk = async () => {
    setAdminStatusMsg('');
    setAdminTrunkOutboundNotice('');
    const u = String(adminOutboundForm.sip_username || '').trim();
    if (!u) {
      const err = 'Indica el sip_username del SIP device.';
      setAdminStatusMsg(err);
      setAdminTrunkOutboundNotice(err);
      return;
    }
    setAdminOutboundSyncBusy(true);
    try {
      const res = await fetch(`${API}/csp/sip-outbound-trunk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sip_username: u, outbound_trunk: 'mystic' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const err = data.error || 'No se pudo actualizar el tronco de salida';
        setAdminStatusMsg(err);
        setAdminTrunkOutboundNotice(err);
        return;
      }
      const as = data.asterisk_sync;
      const base = `Tronco de salida: ${data.device?.sip_username} → mystic-trunk.`;
      let line = `${base} Asterisk sincronizado.`;
      if (as?.skipped) {
        line = `${base} La base de datos sí se guardó, pero NO se envió sync al VPS: ${as.reason || 'sin motivo'} Configura ASTERISK_SYNC_URL y ASTERISK_SYNC_SECRET en Railway (ver server/.env.example).`;
      } else if (as && !as.ok) {
        line = `${base} Error al sincronizar con el agente Asterisk${as.httpStatus != null ? ` (HTTP ${as.httpStatus})` : ''}. ${as.detail || ''}`.trim();
      }
      setAdminStatusMsg(line);
      setAdminTrunkOutboundNotice(line);
    } catch {
      const err = 'Error de conexión.';
      setAdminStatusMsg(err);
      setAdminTrunkOutboundNotice(err);
    } finally {
      setAdminOutboundSyncBusy(false);
    }
  };

  const adminSetTrunkActive = async (id, active) => {
    setAdminStatusMsg('');
    try {
      const res = await fetch(`${API}/csp/sip-trunk-clients/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ active: active ? 1 : 0 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatusMsg(data.error || 'No se pudo actualizar');
        return;
      }
      setAdminStatusMsg(active ? 'Trunk reactivado.' : 'Trunk desactivado (fuera de whitelist lógica).');
      await loadAdminTrunkClients();
    } catch {
      setAdminStatusMsg('Error de conexión.');
    }
  };

  const adminCreditOxapayInvoice = async (trackId, detailUserId) => {
    const tid = String(trackId || '').trim();
    if (!tid) return;
    setAdminStatusMsg('');
    try {
      const res = await fetch(`${API}/csp/oxapay-invoices/credit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ track_id: tid }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatusMsg(data.error || 'No se pudo acreditar');
        return;
      }
      setAdminStatusMsg(data.message || 'Listo.');
      await loadAdminOxapayInvoices();
      await loadAdminCustomers();
      const rid = detailUserId != null ? detailUserId : adminSelectedCustomer?.id;
      if (rid) await loadAdminCustomerDetail(rid);
      loadBilling();
    } catch {
      setAdminStatusMsg('Error de conexión.');
    }
  };

  const loadAdminCustomerDetail = async (id) => {
    const data = await apiGet(`/csp/customers/${id}`).catch(() => ({ ok: false }));
    if (data.ok) {
      setAdminSelectedCustomer({
        ...data.customer,
        topups: data.topups || [],
        oxapay_invoices: data.oxapay_invoices || [],
      });
      setAdminTopupAmount('');
      setAdminSetBalanceExact(
        data.customer?.balance_usd != null ? String(Number(data.customer.balance_usd).toFixed(2)) : ''
      );
      setAdminSetBalanceNote('');
    }
  };

  const adminApplySetBalance = async () => {
    if (!adminSelectedCustomer) return;
    const nb = Number(adminSetBalanceExact);
    if (adminSetBalanceExact === '' || !Number.isFinite(nb) || nb < 0) {
      setAdminStatusMsg('Indica un saldo válido (≥ 0).');
      return;
    }
    try {
      const res = await fetch(`${API}/csp/customers/${adminSelectedCustomer.id}/balance`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          balance_usd: nb,
          note: adminSetBalanceNote.trim() || 'Corrección de saldo (admin)',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatusMsg(data.error || 'No se pudo actualizar el saldo');
        return;
      }
      setAdminStatusMsg(
        `Saldo actualizado: $${Number(data.previous_balance_usd || 0).toFixed(2)} → $${Number(data.new_balance_usd || 0).toFixed(2)}`
      );
      await loadAdminCustomerDetail(adminSelectedCustomer.id);
      await loadAdminCustomers();
      loadBilling();
    } catch {
      setAdminStatusMsg('Error de conexión.');
    }
  };

  const adminDoTopup = async () => {
    if (!adminSelectedCustomer) return;
    const amt = Number(adminTopupAmount);
    if (!amt || amt <= 0) {
      setAdminStatusMsg('Pon un monto válido.');
      return;
    }
    try {
      const res = await fetch(`${API}/csp/customers/${adminSelectedCustomer.id}/topup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount_usd: amt, note: 'Topup manual desde panel admin' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const msg = data.error || 'No se pudo aplicar la recarga';
        setAdminStatusMsg(res.status === 403 ? `${msg}. En producción configura ADMIN_USERS con tu usuario (ej. medinax6) en Railway.` : msg);
        return;
      }
      setAdminStatusMsg('Recarga aplicada.');
      setAdminTopupAmount('');
      await loadAdminCustomerDetail(adminSelectedCustomer.id);
      await loadAdminCustomers();
      loadBilling();
    } catch {
      setAdminStatusMsg('Error de conexión.');
    }
  };

  const adminChangeStatus = async (statusValue) => {
    if (!adminSelectedCustomer) return;
    try {
      const res = await fetch(`${API}/csp/customers/${adminSelectedCustomer.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: statusValue }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatusMsg(data.error || 'No se pudo cambiar el estado');
        return;
      }
      if (data.customer && adminSelectedCustomer?.id === data.customer.id) {
        setAdminSelectedCustomer((prev) =>
          prev ? { ...prev, ...data.customer, topups: prev.topups, oxapay_invoices: prev.oxapay_invoices } : prev
        );
      }
      setAdminStatusMsg(statusValue === 'suspended' ? 'Cliente suspendido.' : 'Cliente reactivado.');
      await loadAdminCustomerDetail(adminSelectedCustomer.id);
      await loadAdminCustomers();
    } catch {
      setAdminStatusMsg('Error de conexión.');
    }
  };

  const loadProfile = async () => {
    const data = await apiGet('/users/me').catch(() => ({}));
    if (data && data.id) {
      setProfileData(data);
      setProfileForm({
        account_number: data.account_number || String(data.id),
        company: data.company || '',
        first_name: data.first_name || '',
        last_name: data.last_name || '',
        telephone1: data.telephone1 || '',
        telephone2: data.telephone2 || '',
        email: data.email || '',
        address1: data.address1 || '',
        address2: data.address2 || '',
        city: data.city || '',
        province_state: data.province_state || '',
        zip_postal_code: data.zip_postal_code || '',
        country: data.country || '',
        timezone: data.timezone || 'Europe/Madrid',
        fax_number: data.fax_number || '',
      });
    }
  };
  const loadSipDevices = async () => {
    const data = await apiGet('/sip-devices').catch(() => ({}));
    if (data?.ok) setSipDevices(data.devices || []);
  };

  useEffect(() => {
    loadProfile();
    loadSipDevices();
  }, []);

  useEffect(() => {
    if (!firstRechargeDeadline) { setCountdownText(''); return; }
    const tick = () => {
      const diff = new Date(firstRechargeDeadline).getTime() - Date.now();
      if (diff <= 0) { setCountdownText('00:00:00'); return; }
      const h = String(Math.floor(diff / 3600000)).padStart(2, '0');
      const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
      const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
      setCountdownText(`${h}:${m}:${s}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [firstRechargeDeadline]);

  useEffect(() => {
    if ((active === 'admin-customers' || active === 'admin-cdr') && !isStaff) setActive('dashboard');
    if (active === 'admin-resellers' && !user?.isAdmin) setActive('dashboard');
  }, [active, user?.isAdmin, isStaff]);

  useEffect(() => {
    if (!billingLoaded) return;
    if (isReseller && !user?.isAdmin && (active === 'dashboard')) {
      setActive('reseller-dashboard');
    }
  }, [isReseller, billingLoaded]);

  useEffect(() => {
    if (active === 'products') loadProducts();
    if (active === 'rates') loadRates(ratesQ);
    if (active === 'billing') loadBilling();
    if (active === 'reports') loadReports();
    if (active === 'settings') loadSettings();
    if (active === 'transactions') loadTransactions();
    if (active === 'admin-customers') {
      loadAdminCustomers();
      if (!isManager) {
        loadAdminPendingDeposits();
        loadAdminOxapayInvoices();
        loadAdminTrunkClients();
        loadGlobalOutbound();
        loadSipProvider();
      }
    }
    if (active === 'admin-resellers') { loadResellers(); loadAdminCustomers(); }
    if (active === 'otp-capture' && user?.isAdmin) { otpVoiceMsgLoad(); }
    if (active === 'reseller-domain') { loadSipDevices(); }
    if (active === 'account-profile') loadProfile();
    if (active === 'account-sipdevices') { loadSipDevices(); loadSettings(); }
  }, [active]);

  useEffect(() => {
    if (active === 'reports') loadReports();
  }, [reportDays]);

  useEffect(() => {
    if (active !== 'admin-customers') return;
    const iv = setInterval(() => { loadAdminCustomers(); }, 5000);
    return () => clearInterval(iv);
  }, [active, adminCustomersQ]);

  /* Aviso cuando el saldo sube (recarga acreditada). Solo después de la primera carga real. */
  useEffect(() => {
    if (!billingLoaded) return;
    const b = Number(balance || 0);
    if (prevBalance.current !== null && b > prevBalance.current + 0.004) {
      toast(`Saldo acreditado: +$${(b - prevBalance.current).toFixed(2)}`, 'ok');
    }
    prevBalance.current = b;
  }, [balance, billingLoaded]);

  const toggleCdrCompact = () => {
    setCdrCompact((v) => {
      try { localStorage.setItem('cs-cdr-compact', v ? '0' : '1'); } catch { /* sin almacenamiento */ }
      return !v;
    });
  };

  const LOW_BALANCE_USD = 5;
  const lowBalance = billingLoaded && Number(balance || 0) < LOW_BALANCE_USD;
  const onLiveChange = (s) => setLiveSessions((prev) => (
    prev.map((x) => x.id).join() === s.map((x) => x.id).join() ? prev : s
  ));

  const kpiBalance = useMemo(() => Number(balance || 0).toFixed(2), [balance]);
  const kpiPaymentLoyalty = useMemo(() => {
    const p = Number(paymentProgress ?? 0);
    return `${p}/100 +10%`;
  }, [paymentProgress]);
  const showLoyaltyCongrats = useMemo(() => {
    if (!lastLoyaltyBonusAt) return false;
    const t = new Date(lastLoyaltyBonusAt).getTime();
    return (Date.now() - t) < 10 * 60 * 1000;
  }, [lastLoyaltyBonusAt]);

  const toggleSipStatus = async (device, newStatus) => {
    try {
      setAccountMsg('');
      if (newStatus && (sipDevices || []).length > 1) {
        for (const d of sipDevices) {
          if (d.id !== device.id && (d.status === 1 || d.status === '1')) {
            await fetch(`${API}/sip-devices/${d.id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ status: false }),
            }).catch(() => null);
          }
        }
      }
      const res = await fetch(`${API}/sip-devices/${device.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: newStatus }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setAccountMsg(data.error || 'Error al actualizar'); return; }
      loadSipDevices();
      setAccountMsg(newStatus ? 'Dispositivo activado. Solo este podrá hacer llamadas.' : 'Dispositivo desactivado.');
    } catch {
      setAccountMsg('Error de conexión.');
    }
  };

  const handleRegisterCall = async (e) => {
    e?.preventDefault();
    if (!customer.trim()) return;
    if (sipDevices?.length > 0) {
      const hasActive = sipDevices.some((d) => (d.status === 1 || d.status === '1'));
      if (!hasActive) {
        setStatus('Activa al menos un dispositivo SIP para hacer llamadas.');
        return;
      }
    }
    setLoading(true);
    setStatus('');
    try {
      const res = await fetch(`${API}/calls`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          customer: customer.trim(),
          phone: phone.trim() || null,
          status: 'nueva',
          notes: notes.trim() || null,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setStatus('Llamada registrada.');
        setCustomer('');
        setPhone('');
        setNotes('');
        loadCalls();
      } else {
        setStatus(data.message || 'Error al registrar');
      }
    } catch (err) {
      setStatus('Error de conexión');
    } finally {
      setLoading(false);
    }
  };

  if (!billingLoaded) {
    // Evita el "flash" del dashboard de cliente normal antes de saber si es reseller.
    return (
      <div style={{ minHeight: '100vh', background: '#050505', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 34, height: 34, border: '3px solid rgba(249,115,22,0.25)', borderTopColor: '#f97316', borderRadius: '50%', animation: 'csSpin 0.8s linear infinite' }} />
        <style>{`@keyframes csSpin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  return (
    <div
      className="cs-panel-with-bg"
      style={panelBackgroundUrl ? {
        backgroundImage: `linear-gradient(180deg, rgba(5,5,8,0.88) 0%, rgba(5,5,8,0.93) 100%), url(${panelBackgroundUrl})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundAttachment: 'fixed',
        backgroundRepeat: 'no-repeat',
      } : undefined}
    >
      <FallingLines speed={liveSessions.length ? 1.7 : 1} intensity={lowBalance ? 1.45 : 1} />
      <ToastHost />
      <div className="cs-shell">
      <aside className="cs-sidebar">
        <div className="cs-brand">
          <div className="cs-logo">
            <img src="/logo.png" alt="NovaDialer" className="cs-logo-img" />
          </div>
          <div>
            <h1 className="cs-brand-title" aria-label="NovaDialer"><PopChars text="Nova" start={80} step={40} /><span className="cs-brand-azul"><PopChars text="Dialer" start={80} step={40} offset={4} /></span></h1>
            <p>Panel de llamadas</p>
          </div>
        </div>
        {isReseller && !user?.isAdmin ? (
          <nav className="cs-nav">
            <a href="#" className={active === 'reseller-dashboard' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('reseller-dashboard'); }}>
              <svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
              <span className="cs-nav-label">Dashboard</span> <span className="cs-badge">Live</span>
            </a>
            <a href="#" className={active === 'reseller-domain' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('reseller-domain'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
              <span className="cs-nav-label">Domain Manager</span> <span className="cs-badge">SIP</span>
            </a>
            <a href="#" className={active === 'reseller-clients' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('reseller-clients'); loadResellerClients(); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              <span className="cs-nav-label">Mis Clientes</span> <span className="cs-badge">{resellerClients.length || 0}</span>
            </a>
            <a href="#" className={active === 'reseller-calls' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('reseller-calls'); loadCalls(); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12 19.79 19.79 0 0 1 1.61 3.53 2 2 0 0 1 3.58 1h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L7.91 8.6a16 16 0 0 0 6 6l.92-.92a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16z"/></svg>
              <span className="cs-nav-label">Call Logs</span> <span className="cs-badge">{kpis.total}</span>
            </a>
            <a href="#" className={active === 'billing' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('billing'); loadBilling(); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
              <span className="cs-nav-label">Billing</span> <span className="cs-badge">$</span>
            </a>
            <a href="#" className={active === 'transactions' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('transactions'); loadTransactions(); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              <span className="cs-nav-label">Transacciones</span> <span className="cs-badge">{kpis.pending}</span>
            </a>
          </nav>
        ) : (
          <nav className="cs-nav">
            <a href="#" className={active === 'dashboard' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('dashboard'); }}>
              <svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
              <span className="cs-nav-label">Dashboard</span> <span className="cs-badge">Live</span>
            </a>
            <a href="#" className={active === 'products' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('products'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
              <span className="cs-nav-label">Productos</span> <span className="cs-badge">{products.length || 0}</span>
            </a>
            <a href="#" className={active === 'calls' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('calls'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12 19.79 19.79 0 0 1 1.61 3.53 2 2 0 0 1 3.58 1h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L7.91 8.6a16 16 0 0 0 6 6l.92-.92a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16z"/></svg>
              <span className="cs-nav-label">Llamadas</span> <span className="cs-badge">{kpis.total}</span>
            </a>
            <a href="#" className={active === 'cdr' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('cdr'); loadCalls(); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
              <span className="cs-nav-label">Registro CDR</span> <span className="cs-badge">CDR</span>
            </a>
            <a href="#" className={active === 'rates' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('rates'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
              <span className="cs-nav-label">Rates</span> <span className="cs-badge">{rates.length || 0}</span>
            </a>
            <a href="#" className={active === 'billing' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('billing'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
              <span className="cs-nav-label">Billing</span> <span className="cs-badge">$</span>
            </a>
            <a href="#" className={active === 'transactions' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('transactions'); loadTransactions(); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              <span className="cs-nav-label">Pendientes</span> <span className="cs-badge">{kpis.pending}</span>
            </a>
            <a href="#" className={active === 'reports' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('reports'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
              <span className="cs-nav-label">Reportes</span> <span className="cs-badge">MVP</span>
            </a>
            <a href="#" className={active === 'settings' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('settings'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
              <span className="cs-nav-label">Settings</span> <span className="cs-badge">MVP</span>
            </a>
            <a href="#" className={active === 'tools' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('tools'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
              <span className="cs-nav-label">Herramientas</span> <span className="cs-badge" style={{ background: 'rgba(255,80,0,0.15)', color: '#ff6030', borderColor: 'rgba(255,80,0,0.25)' }}>New</span>
            </a>
            <a href="#" className={active === 'otp-capture' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('otp-capture'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
              <span className="cs-nav-label">OTP Capture</span> <span className="cs-badge" style={{ background: 'rgba(16,185,129,0.25)', color: '#34d399', borderColor: 'rgba(34,197,94,0.24)' }}>OTP</span>
            </a>
            {isStaff && (
              <a href="#" className={active === 'admin-customers' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('admin-customers'); }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                <span className="cs-nav-label">Clientes</span> <span className="cs-badge" style={{ fontSize: '8.5px' }}>Admin</span>
              </a>
            )}
            {isStaff && (
              <a href="#" className={active === 'admin-cdr' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('admin-cdr'); loadAdminCdr(1); }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
                <span className="cs-nav-label">CDR Global</span> <span className="cs-badge" style={{ fontSize: '8.5px' }}>Admin</span>
              </a>
            )}
            {user?.isAdmin && (
              <a href="#" className={active === 'admin-resellers' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('admin-resellers'); loadResellers(); }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
                <span className="cs-nav-label">Resellers</span> <span className="cs-badge" style={{ fontSize: '8.5px' }}>Admin</span>
              </a>
            )}
            <a href="#" className={active === 'pdf-editor' ? 'cs-active' : ''} onClick={(e) => { e.preventDefault(); setActive('pdf-editor'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
              <span className="cs-nav-label">ST4MENT B4NK</span>
            </a>
          </nav>
        )}
        <div className="cs-divider" />
        <div style={{ padding: '12px 10px 4px 10px', marginTop: 6 }}>
          <div style={{ fontSize: 9.5, color: 'rgba(249,115,22,0.55)', fontWeight: 600, letterSpacing: '0.5px', marginBottom: 10, textTransform: 'uppercase' }}>Bank Numbers</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[
              { bank: 'CAPITAL ONE', num: '24' },
              { bank: 'KEYBANK', num: '18005392968' },
              { bank: 'WELLS FARGO', num: '23 · 18777272932' },
              { bank: 'BANK OF AMERICA', num: '18004321000 · 18006886086' },
              { bank: 'FIFTH THIRD BANK', num: '18009723030' },
              { bank: 'TRUIST BANK', num: '18444878478' },
              { bank: 'SOFI BANK', num: '18554567634' },
              { bank: 'BARCLAYS US', num: '18887108756 · 18882320780' },
              { bank: 'CHASE BANK', num: '18009359935' },
              { bank: 'CITIZENS BANK', num: '18009229999' },
              { bank: 'CITI BANK', num: '18003749700 · 18009505114' },
              { bank: 'U.S. BANK', num: '18008722657' },
              { bank: 'REGIONS BANK', num: '18007344667' },
            ].map((item, i) => (
              <div key={i}>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.9)', letterSpacing: '0.3px', marginBottom: 2 }}>{item.bank}</div>
                <div style={{ fontSize: 10.5, color: '#f97316', fontWeight: 500 }}>{item.num}</div>
              </div>
            ))}
          </div>
        </div>
        <div style={{ padding: '12px 10px', marginTop: 0 }}>
          <div className="cs-card" style={{ padding: 12 }}>
            <div style={{ fontSize: 9.5, color: 'rgba(249,115,22,0.55)', fontWeight: 600, letterSpacing: '0.5px', marginBottom: 5, textTransform: 'uppercase' }}>Sesión</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 10 }}>{user?.username}</div>
            <button
              className="cs-btn cs-btn-primary"
              onClick={onLogout}
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7 }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
              Salir
            </button>
          </div>
        </div>
      </aside>

      <main className="cs-main">
        <div className="cs-topbar">
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0 }}>
            <div className="cs-only-chase-money-topbar">
              ! ONLY CHASE MONEY !
            </div>
          </div>
          <div className="cs-user" style={{ display: 'flex', alignItems: 'center', gap: 12, position: 'relative', flexShrink: 0 }}>
            <span className="cs-live-chip"><span className="cs-live-dot" />En vivo</span>
            <button
              type="button"
              className="cs-btn cs-account-btn"
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              onClick={() => setAccountMenuOpen((o) => !o)}
            >
              <span className="cs-account-avatar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              </span>
              My Account
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            {accountMenuOpen && (
              <>
                <div style={{ position: 'fixed', inset: 0, zIndex: 10 }} onClick={() => setAccountMenuOpen(false)} />
                <div className="cs-account-menu" role="menu">
                  <div className="cs-account-menu-head">{user?.username}</div>
                  <button type="button" role="menuitem" className="cs-menu-item" onClick={() => { setActive('account-profile'); setAccountMenuOpen(false); }}>
                    Profile
                  </button>
                  <button type="button" role="menuitem" className="cs-menu-item" onClick={() => { setActive('account-sipdevices'); setAccountMenuOpen(false); }}>
                    SIP Devices
                  </button>
                  <button type="button" role="menuitem" className="cs-menu-item" onClick={() => { setActive('account-changepassword'); setAccountMenuOpen(false); }}>
                    Change Password
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {PAGE_TITLES[active] && active !== 'reseller-dashboard' && (
          <header className="cs-page-head" key={active}>
            <h2 className="cs-page-title" aria-label={active === 'dashboard' ? `Hola, ${user?.username}` : PAGE_TITLES[active][0]}>
              <PopChars text={active === 'dashboard' ? `Hola, ${user?.username || ''}` : PAGE_TITLES[active][0]} start={60} step={26} accentFrom={active === 'dashboard' ? 6 : -1} />
            </h2>
            <p className="cs-page-sub">{PAGE_TITLES[active][1]}</p>
          </header>
        )}

        {firstRechargeDeadline && countdownText && (
          <div className={`cs-deadline${countdownText === '00:00:00' ? ' is-expired' : ''}`}>
            <div style={{ flex: '1 1 240px', minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 15, color: '#fbbf24', marginBottom: 4 }}>
                {countdownText === '00:00:00' ? 'Tu cuenta ha sido suspendida' : 'Recarga obligatoria'}
              </div>
              <div style={{ color: 'rgba(255,255,255,0.85)', fontSize: 13, lineHeight: 1.5 }}>
                {countdownText === '00:00:00'
                  ? 'No realizaste tu primera recarga dentro de las 24 horas. Tu cuenta fue suspendida automáticamente. Contacta al administrador.'
                  : 'Tienes 24 horas desde tu registro para realizar tu primera recarga o tu cuenta será suspendida automáticamente.'}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
              <div className="cs-deadline-clock">
                {countdownText}
              </div>
              {countdownText !== '00:00:00' && (
                <button
                  className="cs-btn cs-btn-primary cs-btn-red"
                  type="button"
                  onClick={() => { setActive('billing'); loadBilling(); }}
                  style={{ padding: '10px 18px', fontWeight: 800, fontSize: 14, whiteSpace: 'nowrap' }}
                >
                  Recargar ahora
                </button>
              )}
            </div>
          </div>
        )}

        {!active.startsWith('account-') && !active.startsWith('reseller-') && !(isReseller && !user?.isAdmin) && (
        <div className="cs-kpis cs-kpis-5" {...kpiTilt}>
          <div className="cs-kpi cs-kpi-color cs-kpi-usa-flag">
            <div className="cs-kpi-inner">
              <div className="cs-kpi-icon" title="Productos">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M7 7V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v2M6 7v13h12V7"/></svg>
              </div>
              <div className="label">Mis productos</div>
              <div className="value"><CountUp value={1} /></div>
              <div className="hint">NovaDialer</div>
            </div>
          </div>

          <button
            type="button"
            className="cs-kpi cs-kpi-color cs-kpi-usa-flag"
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => { setActive('cdr'); loadCalls(); }}
          >
            <div className="cs-kpi-inner">
              <div className="cs-kpi-icon" title="Llamadas">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3 5.2 2 2 0 0 1 5 3h3a2 2 0 0 1 2 1.7c.2 1 .5 2.1.9 3a2 2 0 0 1-.5 2.1L9.9 11a16 16 0 0 0 3.1 3.1l1.2-1.2a2 2 0 0 1 2.1-.5c.9.4 2 .7 3 .9A2 2 0 0 1 22 16.9Z"/></svg>
              </div>
              <div className="label">Llamadas hoy</div>
              <div className="value">{callsLoaded ? <CountUp value={kpis.today} /> : <span className="cs-skel cs-skel-num" />}</div>
              <div className="hint">Clic para ver registro (CDR)</div>
            </div>
          </button>

          <button
            type="button"
            className="cs-kpi cs-kpi-color cs-kpi-usa-flag"
            style={{ textAlign: 'left', cursor: 'pointer', width: '100%' }}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActive('transactions'); loadTransactions(); }}
            title="Ver transacciones (pagos, depósitos, OxaPay)"
          >
            <div className="cs-kpi-inner">
              <div className="cs-kpi-icon" title="Pendientes">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
              </div>
              <div className="label">Pendientes</div>
              <div className="value">{callsLoaded ? <CountUp value={kpis.pending} /> : <span className="cs-skel cs-skel-num" />}</div>
              <div className="hint">Clic para ver transacciones</div>
            </div>
          </button>

          <button
            type="button"
            className="cs-kpi cs-kpi-color cs-kpi-usa-flag"
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => { setActive('billing'); loadBilling(); }}
          >
            <div className="cs-kpi-inner">
              <div className="cs-kpi-icon" title="Lealtad: cada 100 USD +$10">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
              </div>
              <div className="label">Payment</div>
              <div className="value"><CountUp value={kpiPaymentLoyalty} /></div>
              <div className="hint">Cada 100 USD recargados recibes $10 de bono</div>
            </div>
          </button>

          <button
            type="button"
            className="cs-kpi cs-kpi-color cs-kpi-usa-flag"
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => { setActive('billing'); loadBilling(); }}
            title="Clic para recargar balance"
          >
            <div className="cs-kpi-inner">
              <div className="cs-kpi-icon" title="Balance">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4h-4z"/></svg>
              </div>
              <div className="label">Balance</div>
              <div className="value"><CountUp value={`$${kpiBalance}`} /></div>
              <div className={`hint${lowBalance ? ' is-low' : ''}`}>{lowBalance ? 'Saldo bajo · toca para recargar →' : 'Toca para recargar →'}</div>
            </div>
          </button>
        </div>
        )}

        {active === 'dashboard' && showLoyaltyCongrats && (
          <div className="cs-card cs-loyalty">
            <div className="cs-loyalty-title">¡Felicidades por tu lealtad!</div>
            <div className="cs-loyalty-text">Has recibido +10% en tu balance ($10 USD). Sigue recargando y vuelve a llegar a 100 para otro bono.</div>
          </div>
        )}

        {active === 'dashboard' && (
          <>
          <div className={`cs-stage${liveSessions.length ? ' is-live' : ''}${lowBalance ? ' is-low' : ''}`}>
            <div className="cs-stage-col cs-stage-left">
              {liveSessions[0] && <LiveCallCard session={liveSessions[0]} ratePerMin={cdrDisplayMin} />}
              <section className="cs-card cs-stage-card">
                <div className="cs-section-head">
                  <h3>Últimas llamadas</h3>
                  <button className="cs-link-btn" type="button" onClick={() => { setActive('cdr'); loadCalls(); }}>Ver todo</button>
                </div>
                {!callsLoaded ? (
                  <div className="cs-skel-rows" aria-label="Cargando llamadas"><span className="cs-skel" /><span className="cs-skel" /><span className="cs-skel" /></div>
                ) : calls.length === 0 ? (
                  <div className="cs-stage-empty">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3 5.2 2 2 0 0 1 5 3h3a2 2 0 0 1 2 1.7c.2 1 .5 2.1.9 3a2 2 0 0 1-.5 2.1L9.9 11a16 16 0 0 0 3.1 3.1l1.2-1.2a2 2 0 0 1 2.1-.5c.9.4 2 .7 3 .9A2 2 0 0 1 22 16.9Z"/></svg>
                    <p>Aún no hay llamadas.</p>
                    <span>Cuando llames desde tu softphone aparecerán aquí.</span>
                  </div>
                ) : (
                  <ul className="cs-stage-list">
                    {calls.slice(0, 5).map((c) => {
                      const st = String(c.status || '').toLowerCase();
                      return (
                        <li key={c.id}>
                          <div className="cs-stage-list-main">
                            <strong>{c.phone || c.customer || '—'}</strong>
                            <span>{c.created_at ? new Date(c.created_at).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}</span>
                          </div>
                          <span className={st === 'cerrada' ? 'cs-tag cs-tag-new' : 'cs-tag'}>
                            {st === 'cerrada' ? 'Contestada' : st === 'nueva' ? 'Sin respuesta' : (c.status || '—')}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="cs-card cs-stage-card">
                <div className="cs-section-head">
                  <h3>Bono de lealtad</h3>
                  <span className="cs-stage-pill">+$10</span>
                </div>
                <div className="cs-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Number(paymentProgress || 0))}>
                  <span style={{ width: `${Math.min(100, Math.max(0, Number(paymentProgress || 0)))}%` }} />
                </div>
                <p className="cs-stage-note">
                  <strong>{Number(paymentProgress || 0)}</strong> de 100 USD recargados. Al llegar a 100 recibes $10 de bono en tu balance.
                </p>
              </section>
            </div>

            <PhoneWidget token={token} balance={balance} onLiveChange={onLiveChange} />

            <div className="cs-stage-col cs-stage-right">
              <section className="cs-card cs-stage-card">
                <div className="cs-section-head"><h3>Acciones rápidas</h3></div>
                <div className="cs-quick">
                  <button type="button" onClick={() => { setActive('billing'); loadBilling(); }}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4h-4z"/></svg>
                    Recargar saldo
                  </button>
                  <button type="button" onClick={() => { setActive('cdr'); loadCalls(); }}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
                    Registro CDR
                  </button>
                  <button type="button" onClick={() => setActive('rates')}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
                    Ver tarifas
                  </button>
                  <button type="button" onClick={() => setActive('account-sipdevices')}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
                    Dispositivos SIP
                  </button>
                </div>
              </section>

              <section className="cs-card cs-stage-card">
                <div className="cs-section-head"><h3>Consultar tarifa</h3></div>
                <form
                  className="cs-stage-search"
                  onSubmit={(e) => { e.preventDefault(); setActive('rates'); }}
                >
                  <input
                    className="cs-field"
                    value={ratesQ}
                    onChange={(e) => setRatesQ(e.target.value)}
                    placeholder="País, prefijo o destino…"
                    aria-label="Buscar tarifa"
                  />
                  <button className="cs-btn cs-btn-primary" type="submit">Buscar</button>
                </form>
                <p className="cs-stage-note">Precio por minuto según el destino. Se cobra por segundo exacto.</p>
              </section>

              <section className="cs-card cs-stage-card">
                <div className="cs-section-head"><h3>Tu cuenta</h3></div>
                <dl className="cs-stage-facts">
                  <div><dt>Usuario</dt><dd>{user?.username}</dd></div>
                  <div><dt>Dispositivos SIP</dt><dd>{sipDevices.length}</dd></div>
                  <div><dt>Llamadas hoy</dt><dd>{kpis.today}</dd></div>
                </dl>
              </section>
            </div>
          </div>

          <div className="cs-insights">
            <CallsChart token={token} />
            <DayTimeline calls={calls} loaded={callsLoaded} />
          </div>
          </>
        )}

        {active === 'transactions' && (
        <section className="cs-card" style={{ marginTop: 16 }}>
          <div className="cs-section-head">
            <h3>Transacciones</h3>
            <button className="cs-link-btn" type="button" onClick={loadTransactions}>Refrescar</button>
          </div>
          <p className="cs-muted" style={{ marginBottom: 12 }}>
            Pagos completados, depósitos manuales e invoices OxaPay. En filas <strong>OxaPay</strong>, <strong>Acreditado al saldo</strong> confirma que el dinero ya está en tu balance; si ves “Pagado en OxaPay — aún no en saldo”, avisa al admin.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table className="cs-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Hora</th>
                  <th>Monto (USD)</th>
                  <th>Tipo</th>
                  <th>Estado</th>
                  <th>Referencia</th>
                </tr>
              </thead>
              <tbody>
                {transactions.length === 0 ? (
                  <tr><td colSpan="6" className="cs-muted">Aún no hay transacciones.</td></tr>
                ) : (
                  transactions.map((t, i) => (
                    <tr key={i}>
                      <td>{t.date}</td>
                      <td>{t.time}</td>
                      <td><strong>${Number(t.amount_usd || 0).toFixed(2)}</strong></td>
                      <td>{t.type || '—'}</td>
                      <td>
                        <span
                          className={
                            t.status === 'Completado' ||
                            t.status === 'Confirmado' ||
                            t.status === 'Pagado' ||
                            t.status === 'Acreditado al saldo'
                              ? 'cs-tag cs-tag-new'
                              : String(t.status || '').includes('aún no en saldo') || String(t.status || '').includes('sin acreditar')
                                ? 'cs-tag cs-tag-danger'
                                : 'cs-tag'
                          }
                          style={{
                            opacity:
                              t.status === 'Pendiente' ||
                              t.status === 'Pendiente de pago' ||
                              String(t.status || '').includes('Confirmando')
                                ? 0.9
                                : 1,
                          }}
                        >
                          {t.status || '—'}
                        </span>
                      </td>
                      <td style={{ color: 'rgba(229,231,235,0.7)', fontSize: 12 }}>{t.reference || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
        )}

        {active === 'calls' && (
        <section className="cs-card" style={{ marginTop: 16 }}>
          <div className="cs-section-head">
            <h3>Recent Calls</h3>
            <button className="cs-link-btn" type="button" onClick={loadCalls}>Refrescar</button>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', margin: '10px 0 12px 0', flexWrap: 'wrap' }}>
            <input
              className="cs-field"
              placeholder="Buscar (cliente, teléfono, estado, notas)…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              style={{ flex: '1 1 200px', minWidth: 0 }}
            />
            <select
              className="cs-field"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ flex: '0 1 180px', minWidth: 0 }}
            >
              <option value="all">Todos los estados</option>
              <option value="nueva">Nueva</option>
              <option value="en progreso">En progreso</option>
              <option value="cerrada">Cerrada</option>
            </select>
            <span style={{ color: 'rgba(229,231,235,0.55)', fontSize: 12 }}>
              Mostrando {Math.min(filteredCalls.length, 25)} de {filteredCalls.length}
            </span>
          </div>
          {calls.length === 0 ? (
            <p style={{ color: 'rgba(229,231,235,0.55)', margin: 0 }}>Aún no hay llamadas.</p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
            <table className="cs-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Caller ID</th>
                  <th>Called Number</th>
                  <th>Destino</th>
                  <th>Disposición</th>
                  <th>Dirección</th>
                  <th>Notas</th>
                </tr>
              </thead>
              <tbody>
                {filteredCalls.slice(0, 25).map((c) => (
                  <tr key={c.id}>
                    <td style={{ color: 'rgba(229,231,235,0.65)' }}>{new Date(c.created_at).toLocaleString()}</td>
                    <td>{user?.username}</td>
                    <td>{c.phone || <span style={{ color: 'rgba(229,231,235,0.45)' }}>—</span>}</td>
                    <td><strong>{c.customer}</strong></td>
                    <td>
                      <select
                        className="cs-field"
                        value={(c.status || 'nueva').toLowerCase()}
                        onChange={(e) => updateCall(c.id, { status: e.target.value })}
                        disabled={savingId === c.id}
                        style={{ width: 160, padding: '8px 10px', borderRadius: 10 }}
                      >
                        <option value="nueva">Nueva</option>
                        <option value="en progreso">En progreso</option>
                        <option value="cerrada">Cerrada</option>
                      </select>
                    </td>
                    <td><span className="cs-tag cs-tag-note">Outbound</span></td>
                    <td><span className="cs-tag">Standard</span></td>
                    <td>
                      <input
                        className="cs-field"
                        key={c.id + (c.notes || '')}
                        defaultValue={c.notes || ''}
                        placeholder={c.call_id ? 'CDR sistema (no editable)' : 'Agregar nota…'}
                        onBlur={(e) => !c.call_id && updateCall(c.id, { notes: e.target.value })}
                        disabled={savingId === c.id || !!c.call_id}
                        title={c.call_id ? 'Las llamadas facturadas por Asterisk no permiten editar este texto.' : ''}
                        style={{ padding: '8px 10px', borderRadius: 10 }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
          <p className="cs-help" style={{ marginTop: 12 }}>
            Mostrando los últimos 25 registros. Luego añadimos paginación y filtros.
          </p>
        </section>
        )}

        {active === 'cdr' && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <div className="cs-section-head" style={{ flexWrap: 'wrap', gap: 12 }}>
              <h3 style={{ margin: 0 }}>CDR — Registro de llamadas</h3>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button className="cs-link-btn" type="button" onClick={loadCalls}>Refrescar</button>
                <button className="cs-link-btn" type="button" aria-pressed={cdrCompact} onClick={toggleCdrCompact}>{cdrCompact ? 'Vista cómoda' : 'Vista compacta'}</button>
                <button
                  className="cs-btn"
                  type="button"
                  onClick={() => {
                    const head = ['From', 'Caller ID', 'Called Number', 'SIP User', 'Destination', 'Duration', 'Credit used', 'Disposition', 'Reason', 'Recording'];
                    const fmt = (d) => (d ? new Date(d).toISOString().slice(0, 19).replace('T', ' ') : '');
                    const disp = (s) => (s === 'cerrada' ? 'Answered' : (s === 'nueva' ? 'No answer' : (s || '—')));
                    const rows = calls.map((c) => {
                      const cred = getCdrDisplayCredit(c, cdrDisplayMin, cdrChargeMin, user?.isAdmin).toFixed(4);
                      return [fmt(c.created_at), c.caller_id || '—', c.phone || '—', c.username || user?.username || '—', c.status || '—', '—', cred, disp(c.status), formatCdrBillingReason(c, cdrDisplayMin, cdrChargeMin, user?.isAdmin), '—'].join(',');
                    });
                    const csv = [head.join(','), ...rows].join('\n');
                    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = `novadialer-cdr-${new Date().toISOString().slice(0, 10)}.csv`;
                    a.click();
                    URL.revokeObjectURL(a.href);
                  }}
                >
                  Report (CSV)
                </button>
              </div>
            </div>
            <p style={{ color: 'rgba(229,231,235,0.6)', fontSize: 12, marginTop: 4, marginBottom: 12 }}>
              {user?.isAdmin ? (
                <>Registro con fecha, duración y disposición. <strong>Credit used</strong> y <strong>Reason</strong> muestran el cobro real (tarifa {cdrChargeMin.toFixed(2)}/min, por segundo).</>
              ) : (
                <>Registro de llamadas. Cobro por segundo exacto, desde que el destino contesta.</>
              )}
            </p>
            {calls.length === 0 ? (
              <p style={{ color: 'rgba(229,231,235,0.55)', margin: 0 }}>Aún no hay llamadas registradas.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className={`cs-table${cdrCompact ? ' is-compact' : ''}`}>
                  <thead>
                    <tr>
                      <th>From</th>
                      <th>Caller ID</th>
                      <th>Called Number</th>
                      <th>SIP User</th>
                      <th>Destination</th>
                      <th>Duration</th>
                      <th>Credit used</th>
                      <th>Disposition</th>
                      <th>Reason</th>
                      <th>Recording</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calls.map((c) => {
                      const created = c.created_at ? new Date(c.created_at) : null;
                      const fromStr = created ? created.toISOString().slice(0, 19).replace('T', ' ') : '—';
                      const dur = c.duration != null && c.duration > 0 ? `${Math.floor(c.duration / 60)}:${String(c.duration % 60).padStart(2, '0')}` : '—';
                      const credit = getCdrDisplayCredit(c, cdrDisplayMin, cdrChargeMin, user?.isAdmin).toFixed(4);
                      const dispRaw = c.disposition || c.status || '';
                      const disposition = dispRaw.toUpperCase() === 'ANSWER' || dispRaw.toUpperCase() === 'ANSWERED' || dispRaw === 'cerrada' ? 'Answered' : dispRaw === 'nueva' ? 'No answer' : (dispRaw || '—');
                      return (
                        <tr key={c.id}>
                          <td style={{ color: 'rgba(229,231,235,0.8)', whiteSpace: 'nowrap' }}>{fromStr}</td>
                          <td>{c.caller_id || '—'}</td>
                          <td>{c.phone || '—'}</td>
                          <td>{c.sip_username || c.username || user?.username || '—'}</td>
                          <td>{c.phone || '—'}</td>
                          <td>{dur}</td>
                          <td>{credit}</td>
                          <td><span className="cs-tag">{disposition}</span></td>
                          <td style={{ maxWidth: 220 }}>{formatCdrBillingReason(c, cdrDisplayMin, cdrChargeMin, user?.isAdmin)}</td>
                          <td style={{ color: 'rgba(229,231,235,0.45)' }}>—</td>
                        </tr>
                      );
                    })}
                    <tr style={{ borderTop: '2px solid rgba(255,255,255,0.12)', fontWeight: 700 }}>
                      <td colSpan={5}>General total</td>
                      <td>{(() => { const t = calls.reduce((s, c) => s + (c.duration || 0), 0); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; })()}</td>
                      <td>{calls.reduce((s, c) => s + getCdrDisplayCredit(c, cdrDisplayMin, cdrChargeMin, user?.isAdmin), 0).toFixed(4)}</td>
                      <td colSpan={3} />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
            <p style={{ color: 'rgba(229,231,235,0.5)', fontSize: 11, marginTop: 12 }}>
              {calls.length} registro(s).
            </p>
            {callsPagination.total > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
                <span style={{ color: 'rgba(229,231,235,0.7)', fontSize: 12 }}>
                  Mostrando {(callsPagination.page - 1) * callsPagination.limit + 1}-{Math.min(callsPagination.page * callsPagination.limit, callsPagination.total)} de {callsPagination.total}
                </span>
                <button
                  type="button"
                  className="cs-link-btn"
                  disabled={callsPagination.page <= 1}
                  onClick={() => loadCalls(callsPagination.page - 1, callsPagination.limit)}
                >
                  Anterior
                </button>
                <button
                  type="button"
                  className="cs-link-btn"
                  disabled={callsPagination.page * callsPagination.limit >= callsPagination.total}
                  onClick={() => loadCalls(callsPagination.page + 1, callsPagination.limit)}
                >
                  Siguiente
                </button>
              </div>
            )}
          </section>
        )}

        {active === 'products' && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <div className="cs-section-head">
              <h3>My Products</h3>
              <button className="cs-link-btn" type="button" onClick={loadProducts}>Refrescar</button>
            </div>
            <table className="cs-table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Categoría</th>
                  <th>Precio (USD)</th>
                  <th>Setup Fee</th>
                  <th>Bill Type</th>
                  <th>Bill Days</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(products.length ? products : [{ id: 'demo', name: 'NovaDialer', category: 'Dialer', price_usd: 0, setup_fee_usd: 0, bill_type: 'subscription', bill_days: 30, status: 'active' }]).map((p) => (
                  <tr key={p.id}>
                    <td><strong>{p.name}</strong></td>
                    <td>{p.category || '—'}</td>
                    <td>${Number(p.price_usd || 0).toFixed(2)}</td>
                    <td>${Number(p.setup_fee_usd || 0).toFixed(2)}</td>
                    <td>{p.bill_type || '—'}</td>
                    <td>{p.bill_days || '—'}</td>
                    <td><span className="cs-tag cs-tag-new">{p.status || 'active'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {active === 'rates' && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <div className="cs-section-head">
              <h3>Rates</h3>
              <button className="cs-link-btn" type="button" onClick={() => loadRates(ratesQ)}>Buscar</button>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <input className="cs-field" value={ratesQ} onChange={(e) => setRatesQ(e.target.value)} placeholder="Buscar destino o prefijo…" style={{ maxWidth: 420 }} />
              <button className="cs-btn" type="button" onClick={() => loadRates(ratesQ)}>Actualizar</button>
            </div>
            <table className="cs-table">
              <thead>
                <tr>
                  <th>Prefix</th>
                  <th>Destination</th>
                  <th>Rate (USD)</th>
                </tr>
              </thead>
              <tbody>
                {rates.length === 0 ? (
                  <tr><td colSpan="3" className="cs-muted">No hay rates todavía.</td></tr>
                ) : rates.map((r) => (
                  <tr key={r.id}>
                    <td>{r.prefix}</td>
                    <td><strong>{r.destination}</strong></td>
                    <td>${Number(r.rate_usd).toFixed(6)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {ratesPagination.total > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
                <span style={{ color: 'rgba(229,231,235,0.7)', fontSize: 12 }}>
                  Mostrando {(ratesPagination.page - 1) * ratesPagination.limit + 1}-{Math.min(ratesPagination.page * ratesPagination.limit, ratesPagination.total)} de {ratesPagination.total}
                </span>
                <button
                  type="button"
                  className="cs-link-btn"
                  disabled={ratesPagination.page <= 1}
                  onClick={() => loadRates(ratesQ, ratesPagination.page - 1, ratesPagination.limit)}
                >
                  Anterior
                </button>
                <button
                  type="button"
                  className="cs-link-btn"
                  disabled={ratesPagination.page * ratesPagination.limit >= ratesPagination.total}
                  onClick={() => loadRates(ratesQ, ratesPagination.page + 1, ratesPagination.limit)}
                >
                  Siguiente
                </button>
              </div>
            )}
          </section>
        )}

        {active === 'billing' && (
          <div style={{ marginTop: 16 }} className="cs-center">
            <div className="cs-topup-wrap">
              <div className="cs-topup-card">
                <div className="cs-topup-head">
                  <div className="coin">₿</div>
                  <h3>TopUp</h3>
                  <p>Recarga tu balance: Crypto (OxaPay) o Recarga manual (sin OxaPay).</p>
                </div>
                <div className="cs-topup-body">
                  {isReseller && !user?.isAdmin && (
                    <div style={{ background: 'rgba(251,191,36,0.12)', border: '1px solid rgba(251,191,36,0.35)', borderRadius: 8, padding: '10px 14px', marginBottom: 12, fontSize: 13, color: '#fbbf24', display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 16 }}>⚠️</span>
                      <span>Recarga para tu cuenta: de <strong>${RESELLER_MIN_RECHARGE.toFixed(2)}</strong> a <strong>${RESELLER_MAX_RECHARGE.toFixed(2)} USD</strong></span>
                    </div>
                  )}
                  <div className="cs-topup-amount">
                    <div className="sym">$</div>
                    <input
                      value={topupAmount}
                      onChange={(e) => setTopupAmount(e.target.value)}
                      placeholder={isReseller && !user?.isAdmin ? `De $${RESELLER_MIN_RECHARGE} a $${RESELLER_MAX_RECHARGE} USD` : 'Enter amount (USD)'}
                      inputMode="decimal"
                      min={isReseller && !user?.isAdmin ? RESELLER_MIN_RECHARGE : 1}
                      max={isReseller && !user?.isAdmin ? RESELLER_MAX_RECHARGE : undefined}
                    />
                  </div>

                  <div className="cs-topup-summary">
                    <div className="row"><span>Amount</span><strong>${Number(topupAmount || 0).toFixed(2)}</strong></div>
                    <div className="row"><span>Fee</span><strong>Payer</strong></div>
                    <div className="row"><span>Balance actual</span><strong>${kpiBalance}</strong></div>
                  </div>

                  {status && <div className={status.includes('aplicada') ? 'cs-msg-ok' : 'cs-msg-err'} style={{ marginTop: 12 }}>{status}</div>}

                  <div className="cs-topup-actions" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    {!oxaPayUrl ? (
                      <button className="cs-btn cs-btn-primary" type="button" onClick={startOxaPayTopup} disabled={oxaPayRedirecting} style={{ minWidth: 160 }}>
                        {oxaPayRedirecting ? 'Generando enlace…' : 'Crypto (OxaPay)'}
                      </button>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                        <a
                          href={oxaPayUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cs-btn cs-btn-primary cs-btn-red"
                          style={{ textAlign: 'center', textDecoration: 'none', padding: '12px 20px', fontSize: 16, borderRadius: 10, display: 'block' }}
                        >
                          💳 Ir a pagar con OxaPay →
                        </a>
                        <button type="button" className="cs-link-btn" onClick={() => { setOxaPayUrl(null); setTopupAmount(''); }} style={{ fontSize: 12, color: 'rgba(229,231,235,0.5)' }}>
                          Cancelar / cambiar monto
                        </button>
                      </div>
                    )}
                    <button className="cs-btn" type="button" onClick={() => { setShowCryptoManual(!showCryptoManual); setStatus(''); if (!showCryptoManual) loadCryptoWallets(); }} style={{ border: '1px solid rgba(255,255,255,0.3)' }}>
                      {showCryptoManual ? 'Ocultar recarga manual' : 'Recarga manual (cripto)'}
                    </button>
                  </div>
                  {showCryptoManual && (
                    <div style={{ marginTop: 16, padding: 16, background: 'rgba(0,0,0,0.2)', borderRadius: 8 }}>
                      <h4 style={{ margin: '0 0 8px', fontSize: 15 }}>Elige la criptomoneda para recargar</h4>
                      <p style={{ color: 'rgba(229,231,235,0.7)', fontSize: 12, marginBottom: 14 }}>Indica el monto arriba (USD). Selecciona una opción y envía a la dirección que aparecerá. Después rellena "Ya envié el pago".</p>
                      {cryptoWallets.length === 0 ? (
                        <p className="cs-muted">No hay direcciones configuradas. El administrador debe añadir CRYPTO_WALLETS en Railway.</p>
                      ) : (
                        <>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
                            {cryptoWallets.map((w) => {
                              const isSelected = selectedCryptoWallet && selectedCryptoWallet.currency === w.currency && selectedCryptoWallet.network === w.network;
                              return (
                                <button
                                  key={`${w.currency}-${w.network}`}
                                  type="button"
                                  className="cs-btn"
                                  onClick={() => { setSelectedCryptoWallet(w); setManualDepositCurrency(w.currency); }}
                                  style={{
                                    display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px',
                                    border: isSelected ? '2px solid rgba(34,197,94,0.8)' : '1px solid rgba(255,255,255,0.2)',
                                    background: isSelected ? 'rgba(34,197,94,0.15)' : 'rgba(255,255,255,0.05)',
                                    borderRadius: 10,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <span style={{ fontSize: 22 }}>{w.logo || w.currency.charAt(0)}</span>
                                  <span><strong>{w.currency}</strong></span>
                                  <span style={{ color: 'rgba(229,231,235,0.65)', fontSize: 12 }}>{w.network}</span>
                                </button>
                              );
                            })}
                          </div>
                          {selectedCryptoWallet && (
                            <div style={{ padding: 14, background: 'rgba(255,255,255,0.06)', borderRadius: 8, marginBottom: 16 }}>
                              <div style={{ fontSize: 12, color: 'rgba(229,231,235,0.7)', marginBottom: 6 }}>
                                Dirección <strong>{selectedCryptoWallet.currency}</strong> ({selectedCryptoWallet.network})
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                <code style={{ flex: 1, minWidth: 0, wordBreak: 'break-all', fontSize: 13 }}>{selectedCryptoWallet.address}</code>
                                <button type="button" className="cs-btn cs-btn-primary" style={{ padding: '8px 14px' }} onClick={() => copyToClipboard(selectedCryptoWallet.address)}>
                                  Copiar
                                </button>
                              </div>
                            </div>
                          )}
                          <div style={{ marginTop: 16 }}>
                            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Ya envié el pago</h4>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                              <div style={{ flex: '1 1 140px', minWidth: 0 }}>
                                <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Moneda / Red</label>
                                <select
                                  className="cs-field"
                                  value={selectedCryptoWallet ? `${selectedCryptoWallet.currency}|${selectedCryptoWallet.network}` : ''}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    if (!v) { setManualDepositCurrency(''); setSelectedCryptoWallet(null); return; }
                                    const [cur, net] = v.split('|');
                                    const w = cryptoWallets.find(x => x.currency === cur && x.network === net);
                                    if (w) { setManualDepositCurrency(w.currency); setSelectedCryptoWallet(w); }
                                  }}
                                  style={{ width: '100%' }}
                                >
                                  <option value="">Selecciona</option>
                                  {cryptoWallets.map((w) => (
                                    <option key={`${w.currency}-${w.network}`} value={`${w.currency}|${w.network}`}>{w.currency} ({w.network})</option>
                                  ))}
                                </select>
                              </div>
                              <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                                <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>TX Hash <span style={{ color: 'var(--danger, #ef4444)' }}>(obligatorio)</span></label>
                                <input className="cs-field" value={manualDepositTxHash} onChange={(e) => setManualDepositTxHash(e.target.value)} placeholder="Ej. 0x... o hash desde Binance" style={{ width: '100%' }} required />
                              </div>
                              <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={submitManualDeposit} disabled={manualDepositSending} style={{ alignSelf: 'flex-end' }}>
                                {manualDepositSending ? 'Enviando…' : 'Registrar envío'}
                              </button>
                            </div>
                            <div className="cs-card" style={{ marginTop: 12, padding: 12, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.08)', borderRadius: 10 }}>
                              <p style={{ margin: 0, fontSize: 12, color: 'rgba(229,231,235,0.9)' }}>
                                <strong>Importante:</strong> Debes copiar el hash de la transacción correctamente desde Binance o tu wallet. Si lo ingresas mal o incompleto, no podremos rastrear el pago y <strong>no nos hacemos responsables de la transacción</strong>. El saldo se acreditará automáticamente cuando la red confirme el envío.
                              </p>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  {user && user.isAdmin === true && (
                    <>
                      <p style={{ marginTop: 12, fontSize: 12, color: 'rgba(229,231,235,0.6)' }}>
                        Si OxaPay da error de clave: usa <strong>Merchant API Key</strong> (no Payout) y añade la IP del servidor.{' '}
                        <button type="button" className="cs-link-btn" style={{ padding: 0, fontSize: 12 }} onClick={fetchServerIp}>
                          Ver IP del servidor
                        </button>
                      </p>
                      {serverIpHint && <div className="cs-msg-ok" style={{ marginTop: 8, wordBreak: 'break-all' }}>{serverIpHint}</div>}
                    </>
                  )}
                  <div style={{ marginTop: 16 }}>
                    <div className="cs-section-head">
                      <h3 style={{ margin: 0 }}>Payments</h3>
                      <button className="cs-link-btn" type="button" onClick={loadBilling}>Refrescar</button>
                    </div>
                    <table className="cs-table">
                      <thead>
                        <tr>
                          <th>Fecha</th>
                          <th>Método</th>
                          <th>Referencia</th>
                          <th>Monto (USD)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {payments.length === 0 ? (
                          <tr><td colSpan="4" className="cs-muted">Aún no hay pagos.</td></tr>
                        ) : payments.map((p) => (
                          <tr key={p.id}>
                            <td style={{ color: 'rgba(229,231,235,0.65)' }}>{new Date(p.created_at).toLocaleString()}</td>
                            <td>{p.method || '—'}</td>
                            <td>{p.reference || '—'}</td>
                            <td><strong>${Number(p.amount_usd).toFixed(2)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {active === 'reports' && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <div className="cs-section-head">
              <h3>Reports</h3>
              <button className="cs-link-btn" type="button" onClick={loadReports}>Refrescar</button>
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
              <span className="cs-muted">Días:</span>
              <select className="cs-field" value={reportDays} onChange={(e) => setReportDays(Number(e.target.value))} style={{ width: 160 }}>
                <option value={7}>7</option>
                <option value={14}>14</option>
                <option value={30}>30</option>
                <option value={60}>60</option>
              </select>
            </div>
            <table className="cs-table">
              <thead>
                <tr>
                  <th>Día</th>
                  <th>Llamadas</th>
                </tr>
              </thead>
              <tbody>
                {callsByDay.length === 0 ? (
                  <tr><td colSpan="2" className="cs-muted">Sin datos todavía.</td></tr>
                ) : callsByDay.map((r) => (
                  <tr key={r.day}>
                    <td><strong>{r.day}</strong></td>
                    <td>{r.calls}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {active === 'tools' && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <div className="cs-section-head">
              <h3>Herramientas</h3>
            </div>
            <p style={{ color: 'rgba(229,231,235,0.65)', fontSize: 13, marginBottom: 16 }}>
              Selecciona una herramienta para usar durante tus llamadas.
            </p>

            {/* ── NUEVO: FORMULARIO BOMBARDEO GOVDELIVERY ── */}
            <div className="cs-card" style={{ marginBottom: 20, padding: 20, border: '1px solid rgba(249,115,22,0.3)', background: 'rgba(249,115,22,0.06)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <span style={{ fontSize: 24 }}>📧</span>
                <div>
                  <h4 style={{ margin: 0, fontSize: 15 }}>Bombardeo GovDelivery</h4>
                  <p style={{ margin: '4px 0 0 0', fontSize: 12, color: 'rgba(229,231,235,0.6)' }}>
                    Ingresa un correo para suscribirlo múltiples veces al servicio de notificaciones.
                  </p>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <label style={{ display: 'block', marginBottom: 5, fontSize: 13, color: 'rgba(229,231,235,0.8)' }}>Correo Destino</label>
                  <input
                    type="email"
                    className="cs-field"
                    placeholder="correo@ejemplo.com"
                    value={govEmail}
                    onChange={(e) => setGovEmail(e.target.value)}
                    style={{ width: '100%' }}
                  />
                </div>
                <div style={{ flex: '0 0 120px', minWidth: 0 }}>
                  <label style={{ display: 'block', marginBottom: 5, fontSize: 13, color: 'rgba(229,231,235,0.8)' }}>Iteraciones</label>
                  <input
                    type="number"
                    className="cs-field"
                    value={govIterations}
                    onChange={(e) => setGovIterations(Number(e.target.value))}
                    min="1"
                    max="50"
                    style={{ width: '100%' }}
                  />
                </div>
                <button
                  type="button"
                  className="cs-btn cs-btn-primary"
                  disabled={govLoading}
                  onClick={handleGovBombardeo}
                  style={{ whiteSpace: 'nowrap' }}
                >
                  {govLoading ? 'Enviando…' : '🚀 Iniciar Bombardeo'}
                </button>
              </div>
              {govStatus && (
                <div
                  style={{ marginTop: 12, padding: '10px 14px', borderRadius: 8, fontSize: 13 }}
                  className={govStatus.startsWith('✅') ? 'cs-msg-ok' : 'cs-msg-err'}
                >
                  {govStatus}
                </div>
              )}
            </div>
            {/* ── FIN NUEVO ── */}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 14 }}>
              <div className="cs-card" style={{ padding: 16, border: '1px solid rgba(255,255,255,0.1)', opacity: 0.5, cursor: 'not-allowed' }}>
                <div style={{ fontSize: 24, marginBottom: 8 }}>🎙</div>
                <h4 style={{ margin: '0 0 6px 0', fontSize: 14 }}>Cambio de Voz</h4>
                <p style={{ margin: 0, fontSize: 12, color: 'rgba(229,231,235,0.5)' }}>Modifica el tono de tu voz durante la llamada (grave, agudo, normal).</p>
                <span style={{ display: 'inline-block', marginTop: 8, fontSize: 10, padding: '2px 8px', borderRadius: 6, background: 'rgba(251,191,36,0.2)', color: '#fbbf24' }}>Pronto</span>
              </div>
              <div className="cs-card" style={{ padding: 16, border: '1px solid rgba(255,255,255,0.1)', opacity: 0.5, cursor: 'not-allowed' }}>
                <div style={{ fontSize: 24, marginBottom: 8 }}>📞</div>
                <h4 style={{ margin: '0 0 6px 0', fontSize: 14 }}>Grabación de llamadas</h4>
                <p style={{ margin: 0, fontSize: 12, color: 'rgba(229,231,235,0.5)' }}>Graba tus llamadas y descárgalas desde el panel.</p>
                <span style={{ display: 'inline-block', marginTop: 8, fontSize: 10, padding: '2px 8px', borderRadius: 6, background: 'rgba(251,191,36,0.2)', color: '#fbbf24' }}>Pronto</span>
              </div>
              <div className="cs-card" style={{ padding: 16, border: '1px solid rgba(255,255,255,0.1)', opacity: 0.5, cursor: 'not-allowed' }}>
                <div style={{ fontSize: 24, marginBottom: 8 }}>🔢</div>
                <h4 style={{ margin: '0 0 6px 0', fontSize: 14 }}>Auto-Dialer</h4>
                <p style={{ margin: 0, fontSize: 12, color: 'rgba(229,231,235,0.5)' }}>Marca automáticamente una lista de números.</p>
                <span style={{ display: 'inline-block', marginTop: 8, fontSize: 10, padding: '2px 8px', borderRadius: 6, background: 'rgba(251,191,36,0.2)', color: '#fbbf24' }}>Pronto</span>
              </div>
            </div>
          </section>
        )}

        {active === 'admin-customers' && (
          <>
            {!isManager && (<>
            {/* ── Compensación de saldo ── */}
            <section className="cs-card" style={{ marginTop: 16, border: '1px solid rgba(251,191,36,0.35)' }}>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10, color: '#fbbf24' }}>⚡ Compensación de saldo</div>
              <p style={{ fontSize: 12, color: 'rgba(180,180,180,0.85)', margin: '0 0 14px' }}>
                Detecta clientes con sesiones de billing bloqueadas y devuelve el saldo exacto reservado.
              </p>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="cs-btn"
                  disabled={billingFixBusy}
                  onClick={async () => {
                    setBillingFixBusy(true); setBillingFixMsg(''); setBillingFixResult(null);
                    try {
                      const r = await fetch(`${API}/csp/billing-fix/affected`, { headers: { Authorization: `Bearer ${token}` } });
                      const d = await r.json();
                      if (d.ok) { setBillingFixAffected(d.affected || []); setBillingFixMsg(d.affected?.length ? '' : '✓ Sin afectados'); }
                      else { setBillingFixMsg('Error: ' + (d.error || 'desconocido')); }
                    } catch (e) { setBillingFixMsg('Error de red'); }
                    setBillingFixBusy(false);
                  }}
                >
                  {billingFixBusy ? 'Consultando…' : '🔍 Ver afectados'}
                </button>
                {billingFixAffected && billingFixAffected.length > 0 && !billingFixResult && (
                  <button
                    type="button"
                    className="cs-btn cs-btn-primary"
                    disabled={billingFixBusy}
                    onClick={async () => {
                      if (!window.confirm(`¿Devolver saldo a ${billingFixAffected.length} cliente(s)?`)) return;
                      setBillingFixBusy(true); setBillingFixMsg('');
                      try {
                        const r = await fetch(`${API}/csp/billing-fix/apply`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
                        const d = await r.json();
                        if (d.ok) { setBillingFixResult(d); setBillingFixMsg(`✓ Completado: ${d.users_fixed} clientes, $${Number(d.total_credited_usd || 0).toFixed(2)} devueltos`); setBillingFixAffected(null); }
                        else { setBillingFixMsg('Error: ' + (d.error || 'desconocido')); }
                      } catch (e) { setBillingFixMsg('Error de red'); }
                      setBillingFixBusy(false);
                    }}
                  >
                    💰 Devolver saldo ({billingFixAffected.length})
                  </button>
                )}
              </div>
              {billingFixMsg && (
                <p style={{ marginTop: 10, fontSize: 13, color: billingFixMsg.startsWith('✓') ? '#4ade80' : '#f87171' }}>{billingFixMsg}</p>
              )}
              {billingFixAffected && billingFixAffected.length > 0 && (
                <div style={{ marginTop: 14, overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(180,180,180,0.2)' }}>
                        {['Usuario','Saldo actual','Sesiones bloqueadas','Total a devolver'].map(h => (
                          <th key={h} style={{ padding: '6px 10px', textAlign: 'left', color: 'rgba(180,180,180,0.85)', fontWeight: 600, fontSize: 11 }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {billingFixAffected.map(u => (
                        <tr key={u.user_id} style={{ borderBottom: '1px solid rgba(180,180,180,0.08)' }}>
                          <td style={{ padding: '7px 10px', fontWeight: 600 }}>{u.username}</td>
                          <td style={{ padding: '7px 10px', color: '#4ade80' }}>${Number(u.balance_actual || 0).toFixed(2)}</td>
                          <td style={{ padding: '7px 10px' }}>{u.sesiones_bloqueadas}</td>
                          <td style={{ padding: '7px 10px', color: '#fbbf24', fontWeight: 700 }}>${Number(u.total_bloqueado_usd || 0).toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            </>)}
            {/* ── Crear cuenta nueva ── */}
            <section className="cs-card" style={{ marginTop: 16 }}>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 14, color: '#fdba74' }}>+ Crear cuenta de cliente</div>
              {adminCreateUserBackupCode && (
                <div style={{ marginBottom: 14, padding: '12px 16px', background: 'rgba(251,191,36,0.12)', border: '1px solid rgba(251,191,36,0.4)', borderRadius: 8 }}>
                  <div style={{ fontWeight: 700, fontSize: 12, color: '#fbbf24', marginBottom: 8 }}>⚠ Código de respaldo — entrégaselo al cliente</div>
                  <code style={{ fontSize: 14, letterSpacing: 1, color: '#fde68a', display: 'block', marginBottom: 10 }}>{adminCreateUserBackupCode}</code>
                  <button type="button" className="cs-btn" style={{ fontSize: 12, padding: '4px 14px', marginRight: 10 }}
                    onClick={() => { navigator.clipboard.writeText(adminCreateUserBackupCode).catch(() => {}); }}>
                    Copiar código
                  </button>
                  <button type="button" className="cs-link-btn" style={{ fontSize: 12 }} onClick={() => setAdminCreateUserBackupCode(null)}>Cerrar</button>
                </div>
              )}
              <form onSubmit={adminHandleCreateUser} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 180px' }}>
                  <div style={{ fontSize: 11, color: 'rgba(180,180,180,0.8)', marginBottom: 4 }}>Usuario *</div>
                  <input className="cs-field" value={adminCreateUser.username} onChange={e => setAdminCreateUser(p => ({ ...p, username: e.target.value }))} placeholder="Nombre de usuario" />
                </div>
                <div style={{ flex: '1 1 180px' }}>
                  <div style={{ fontSize: 11, color: 'rgba(180,180,180,0.8)', marginBottom: 4 }}>Contraseña *</div>
                  <input className="cs-field" type="text" value={adminCreateUser.password} onChange={e => setAdminCreateUser(p => ({ ...p, password: e.target.value }))} placeholder="Contraseña inicial" />
                </div>
                <div style={{ flex: '0 1 140px' }}>
                  <div style={{ fontSize: 11, color: 'rgba(180,180,180,0.8)', marginBottom: 4 }}>Saldo inicial ($)</div>
                  <input className="cs-field" type="number" min="0" step="0.01" value={adminCreateUser.initial_balance} onChange={e => setAdminCreateUser(p => ({ ...p, initial_balance: e.target.value }))} placeholder="0.00" />
                </div>
                <button type="submit" className="cs-btn cs-btn-primary" disabled={adminCreateUserBusy} style={{ flex: '0 0 auto' }}>
                  {adminCreateUserBusy ? 'Creando…' : 'Crear cuenta'}
                </button>
              </form>
              {adminCreateUserMsg && (
                <p style={{ marginTop: 10, fontSize: 13, color: adminCreateUserMsg.startsWith('✓') ? '#4ade80' : '#f87171', margin: '10px 0 0' }}>{adminCreateUserMsg}</p>
              )}
            </section>

            {!isManager && (<>
            <section className="cs-card" style={{ marginTop: 16 }}>
              <div className="cs-section-head">
                <h3>Salida global de llamadas (todos los clientes)</h3>
                <button className="cs-link-btn" type="button" onClick={loadGlobalOutbound} disabled={adminGlobalOutboundBusy}>
                  Estado actual
                </button>
              </div>
              <p className="cs-muted" style={{ margin: '0 0 14px', fontSize: 12, lineHeight: 1.5 }}>
                Un clic aplica a <strong>todas</strong> las extensiones SIP en Asterisk (sin editar código). Solo salida por <strong>mystic-trunk</strong>. <strong>Automático</strong> o <strong>Todos → Mystic</strong> equivalen a <code>from-internal</code> en el servidor.
              </p>
              <p className="cs-muted" style={{ margin: '0 0 14px', fontSize: 12, lineHeight: 1.5, borderLeft: '3px solid rgba(251,191,36,0.5)', paddingLeft: 10 }}>
                Si oyes <code>auth-incorrect</code>, suele ser <strong>saldo insuficiente</strong>, <code>X-NovaDialer-Secret</code> del VPS distinto de Railway, o <code>sip_username</code> que no coincide con NovaDialer.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'stretch' }}>
                <button
                  type="button"
                  className="cs-btn"
                  disabled={adminGlobalOutboundBusy}
                  onClick={() => adminSaveGlobalOutbound('auto')}
                  style={{
                    flex: '1 1 160px',
                    border: adminGlobalOutbound === 'auto' ? '2px solid rgba(249,115,22,0.85)' : '1px solid rgba(180,180,180,0.35)',
                    background: adminGlobalOutbound === 'auto' ? 'rgba(249,115,22,0.12)' : undefined,
                  }}
                >
                  <span style={{ display: 'block', fontWeight: 700 }}>Automático</span>
                  <span style={{ display: 'block', fontSize: 11, opacity: 0.85, marginTop: 4 }}>Por SIP device (todo mystic-trunk)</span>
                </button>
                <button
                  type="button"
                  className="cs-btn"
                  disabled={adminGlobalOutboundBusy}
                  onClick={() => adminSaveGlobalOutbound('mystic')}
                  style={{
                    flex: '1 1 160px',
                    border: adminGlobalOutbound === 'mystic' ? '2px solid rgba(249,115,22,0.85)' : '1px solid rgba(180,180,180,0.35)',
                    background: adminGlobalOutbound === 'mystic' ? 'rgba(249,115,22,0.12)' : undefined,
                  }}
                >
                  <span style={{ display: 'block', fontWeight: 700 }}>Todos → Mystic</span>
                  <span style={{ display: 'block', fontSize: 11, opacity: 0.85, marginTop: 4 }}>mystic-trunk (principal)</span>
                </button>
              </div>
              {adminGlobalOutboundBusy && (
                <p className="cs-muted" style={{ margin: '12px 0 0', fontSize: 12 }}>Guardando y sincronizando Asterisk…</p>
              )}
              {adminGlobalOutboundMsg && !adminGlobalOutboundBusy && (
                <div style={{ marginTop: 12 }} className={adminOutboundNoticeClass(adminGlobalOutboundMsg)}>
                  {adminGlobalOutboundMsg}
                </div>
              )}
            </section>
            {/* ── Trunk Switcher: proveedor SIP de salida ── */}
            <section className="cs-card" style={{ marginTop: 16 }}>
              <div className="cs-section-head">
                <h3>Proveedor SIP de salida (Trunk Switcher)</h3>
                <button className="cs-link-btn" type="button" onClick={loadSipProvider} disabled={sipProviderBusy}>
                  Cargar config actual
                </button>
              </div>
              <p className="cs-muted" style={{ margin: '0 0 14px', fontSize: 12, lineHeight: 1.5 }}>
                Cambia el proveedor VoIP de salida desde aquí — sin tocar el VPS ni editar archivos. Los cambios se guardan en la base de datos y se envían automáticamente a Asterisk.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 12, marginBottom: 14 }}>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)', marginBottom: 4 }}>Nombre del proveedor</div>
                  <input className="cs-field" value={sipProvider.name} onChange={e => setSipProvider(p => ({ ...p, name: e.target.value }))} placeholder="ej. Mystic Solutions" />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)', marginBottom: 4 }}>Host (IP o dominio) *</div>
                  <input className="cs-field" value={sipProvider.host} onChange={e => setSipProvider(p => ({ ...p, host: e.target.value }))} placeholder="ej. sip.proveedor.com" />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)', marginBottom: 4 }}>Puerto SIP</div>
                  <input className="cs-field" value={sipProvider.port} onChange={e => setSipProvider(p => ({ ...p, port: e.target.value }))} placeholder="5060" type="number" />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)', marginBottom: 4 }}>Usuario SIP *</div>
                  <input className="cs-field" value={sipProvider.username} onChange={e => setSipProvider(p => ({ ...p, username: e.target.value }))} placeholder="ej. richard22" />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)', marginBottom: 4 }}>Contraseña SIP</div>
                  <div style={{ position: 'relative' }}>
                    <input className="cs-field" type={sipProviderShowPass ? 'text' : 'password'} value={sipProvider.password} onChange={e => setSipProvider(p => ({ ...p, password: e.target.value }))} placeholder="Vacío = no cambia" style={{ paddingRight: 38 }} />
                    <button type="button" onClick={() => setSipProviderShowPass(v => !v)} style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'rgba(180,180,180,0.8)', cursor: 'pointer', fontSize: 14 }}>
                      {sipProviderShowPass ? '🙈' : '👁'}
                    </button>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)', marginBottom: 4 }}>From User (caller ID SIP)</div>
                  <input className="cs-field" value={sipProvider.fromuser} onChange={e => setSipProvider(p => ({ ...p, fromuser: e.target.value }))} placeholder="igual al usuario si vacío" />
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                  <input type="checkbox" checked={sipProvider.register === 'true'} onChange={e => setSipProvider(p => ({ ...p, register: e.target.checked ? 'true' : 'false' }))} />
                  Registrar trunk en el proveedor (REGISTER)
                </label>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <button className="cs-btn cs-btn-primary" type="button" disabled={sipProviderBusy} onClick={saveSipProvider}>
                  {sipProviderBusy ? 'Guardando…' : '💾 Guardar y sincronizar Asterisk'}
                </button>
                <button className="cs-btn" type="button" disabled={sipProviderBusy} onClick={testSipProvider} style={{ border: '1px solid rgba(180,180,180,0.35)' }}>
                  {sipProviderBusy ? 'Probando…' : '🔌 Probar conexión (sin guardar)'}
                </button>
              </div>
              {sipProviderMsg && !sipProviderBusy && (
                <div style={{ marginTop: 12 }} className={adminOutboundNoticeClass(sipProviderMsg)}>
                  {sipProviderMsg}
                </div>
              )}
              {sipProviderBusy && (
                <p className="cs-muted" style={{ margin: '10px 0 0', fontSize: 12 }}>Comunicando con el VPS y recargando Asterisk…</p>
              )}
            </section>

            {adminPendingDeposits.length > 0 && (
              <section className="cs-card" style={{ marginTop: 16 }}>
                <div className="cs-section-head">
                  <h3>Depósitos manuales pendientes (cripto)</h3>
                  <button className="cs-link-btn" type="button" onClick={loadAdminPendingDeposits}>Refrescar</button>
                </div>
                <p style={{ color: 'rgba(229,231,235,0.65)', fontSize: 12, marginBottom: 10 }}>Cuando el saldo llegue a tu billetera, confirma para abonar al cliente.</p>
                <table className="cs-table">
                  <thead>
                    <tr>
                      <th>Usuario</th>
                      <th>Monto (USD)</th>
                      <th>Red</th>
                      <th>TX / Ref</th>
                      <th>Fecha</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminPendingDeposits.map((d) => (
                      <tr key={d.id}>
                        <td><strong>{d.username}</strong></td>
                        <td>${Number(d.amount_usd).toFixed(2)}</td>
                        <td>{d.currency} {d.network ? `(${d.network})` : ''}</td>
                        <td style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis' }} title={d.tx_hash}>{d.tx_hash || '—'}</td>
                        <td style={{ fontSize: 12, color: 'rgba(229,231,235,0.7)' }}>{new Date(d.created_at).toLocaleString()}</td>
                        <td>
                          <button className="cs-btn cs-btn-primary" type="button" onClick={() => confirmPendingDeposit(d.id)} style={{ padding: '6px 12px' }}>
                            Confirmar y abonar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
            <section className="cs-card" style={{ marginTop: 16 }}>
              <div className="cs-section-head">
                <h3>Trunk SIP (whitelist + tarifa)</h3>
                <button className="cs-link-btn" type="button" onClick={loadAdminTrunkClients}>Refrescar</button>
              </div>
              <p className="cs-muted" style={{ marginBottom: 12, fontSize: 12 }}>
                Activa aquí el plan especial por <strong>sip_username</strong> (debe existir en SIP Devices del cliente). La IP es referencia; en el <strong>firewall/VPS</strong> debes permitir el tráfico del cliente (p. ej. <code>204.12.211.147</code>) hacia SIP+RTP.{' '}
                <strong>Plan tornillo_v1:</strong> <strong>USD 2 por minuto</strong>, cobrado por segundo exacto (sin bloques): ej. 30 s→$1.00; 45 s→$1.50; 1:00→$2.00; 1:30→$3.00. Las llamadas de menos de 9 s no se cobran.
              </p>
              <div style={{ marginBottom: 16, padding: 14, borderRadius: 12, border: '1px solid rgba(249,115,22,0.35)', background: 'rgba(249,115,22,0.08)' }}>
                <div style={{ fontWeight: 700, marginBottom: 6, fontSize: 14 }}>Tronco de salida Asterisk (revendedor)</div>
                <p className="cs-muted" style={{ margin: '0 0 10px', fontSize: 12, lineHeight: 1.45 }}>
                  Todas las extensiones usan <strong>mystic-trunk</strong> (<code>from-internal</code>). Indica el <code>sip_username</code> y pulsa sincronizar para escribir en Asterisk.
                </p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                  <div style={{ flex: '1 1 140px' }}>
                    <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>sip_username</div>
                    <input className="cs-field" value={adminOutboundForm.sip_username} onChange={(e) => setAdminOutboundForm((f) => ({ ...f, sip_username: e.target.value }))} placeholder="ej. tornillo" />
                  </div>
                  <div style={{ flex: '0 1 220px' }}>
                    <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>Tronco</div>
                    <input className="cs-field" value="mystic-trunk (único)" readOnly style={{ opacity: 0.9 }} title="Solo mystic-trunk" />
                  </div>
                  <button
                    className="cs-btn cs-btn-primary"
                    type="button"
                    disabled={adminOutboundSyncBusy}
                    onClick={adminSaveOutboundTrunk}
                  >
                    {adminOutboundSyncBusy ? 'Sincronizando…' : 'Aplicar y sincronizar Asterisk'}
                  </button>
                </div>
                {adminOutboundSyncBusy && (
                  <p className="cs-muted" style={{ margin: '10px 0 0', fontSize: 12 }}>
                    Enviando al servidor y regenerando configuración SIP en Asterisk…
                  </p>
                )}
                {adminTrunkOutboundNotice && !adminOutboundSyncBusy && (
                  <div style={{ marginTop: 10 }} className={adminOutboundNoticeClass(adminTrunkOutboundNotice)}>
                    {adminTrunkOutboundNotice}
                  </div>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10, marginBottom: 12 }}>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>SIP username</div>
                  <input className="cs-field" value={trunkForm.sip_username} onChange={(e) => setTrunkForm((f) => ({ ...f, sip_username: e.target.value }))} />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>IP cliente (referencia)</div>
                  <input className="cs-field" value={trunkForm.allowed_ip} onChange={(e) => setTrunkForm((f) => ({ ...f, allowed_ip: e.target.value }))} placeholder="204.12.211.147" />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>Plan</div>
                  <input className="cs-field" value={trunkForm.billing_plan} disabled style={{ opacity: 0.85 }} title="tornillo_v1: ceil(seg/30)×$1 por llamada; solo este trunk activo" />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>Notas</div>
                  <input className="cs-field" value={trunkForm.notes} onChange={(e) => setTrunkForm((f) => ({ ...f, notes: e.target.value }))} />
                </div>
              </div>
              <button className="cs-btn cs-btn-primary" type="button" onClick={adminSaveTrunkClient} style={{ marginBottom: 16 }}>
                Guardar / reactivar trunk
              </button>
              {adminTrunkClients.length === 0 ? (
                <p className="cs-muted">Ningún trunk configurado.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="cs-table">
                    <thead>
                      <tr>
                        <th>Usuario panel</th>
                        <th>SIP</th>
                        <th>IP</th>
                        <th>Plan</th>
                        <th>Activo</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {adminTrunkClients.map((t) => (
                        <tr key={t.id}>
                          <td>{t.username}</td>
                          <td><strong>{t.sip_username}</strong></td>
                          <td style={{ fontSize: 12 }}>{t.allowed_ip || '—'}</td>
                          <td>{t.billing_plan}</td>
                          <td>{Number(t.active) === 1 ? <span className="cs-tag cs-tag-new">Sí</span> : <span className="cs-tag cs-tag-danger">No</span>}</td>
                          <td>
                            {Number(t.active) === 1 ? (
                              <button className="cs-btn" type="button" style={{ padding: '6px 12px' }} onClick={() => adminSetTrunkActive(t.id, false)}>
                                Quitar whitelist
                              </button>
                            ) : (
                              <button className="cs-btn cs-btn-primary" type="button" style={{ padding: '6px 12px' }} onClick={() => adminSetTrunkActive(t.id, true)}>
                                Reactivar
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section className="cs-card" style={{ marginTop: 16 }}>
              <div className="cs-section-head">
                <h3>OxaPay — invoices</h3>
                <button className="cs-link-btn" type="button" onClick={loadAdminOxapayInvoices}>Refrescar</button>
              </div>
              <p className="cs-muted" style={{ marginBottom: 12, fontSize: 12 }}>
                <strong>En saldo</strong> = NovaDialer ya registró el pago y sumó al balance. Si en OxaPay figura cobrado y aquí sigue <strong>No</strong>, revisa el webhook; puedes <strong>Acreditar</strong> tras verificar en el panel de OxaPay (no duplica si ya estaba acreditado).
              </p>
              {adminOxapayInvoices.length === 0 ? (
                <p className="cs-muted">No hay invoices recientes.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="cs-table">
                    <thead>
                      <tr>
                        <th>Usuario</th>
                        <th>Track ID</th>
                        <th>USD</th>
                        <th>Estado (IPN)</th>
                        <th>En saldo</th>
                        <th>Creado</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {adminOxapayInvoices.map((inv) => {
                        const credited = Boolean(inv.balance_credited === true || inv.balance_credited === 1);
                        return (
                          <tr key={`${inv.track_id}-${inv.id}`} style={{ background: credited ? undefined : 'rgba(251,191,36,0.08)' }}>
                            <td><strong>{inv.username}</strong></td>
                            <td style={{ fontSize: 11, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }} title={inv.track_id}>{inv.track_id}</td>
                            <td>${Number(inv.amount_usd || 0).toFixed(2)}</td>
                            <td><span className="cs-tag">{inv.status || '—'}</span></td>
                            <td>{credited ? <span className="cs-tag cs-tag-new">Sí</span> : <span className="cs-tag cs-tag-danger">No</span>}</td>
                            <td style={{ fontSize: 12, color: 'rgba(229,231,235,0.7)' }}>{inv.created_at ? new Date(inv.created_at).toLocaleString() : '—'}</td>
                            <td>
                              {!credited && (
                                <button className="cs-btn cs-btn-primary" type="button" style={{ padding: '6px 12px' }} onClick={() => adminCreditOxapayInvoice(inv.track_id, inv.user_id)}>
                                  Acreditar
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            </>)}
            <section className="cs-card" style={{ marginTop: 16, display: 'grid', gridTemplateColumns: 'minmax(0, 2.2fr) minmax(0, 1.8fr)', gap: 20 }}>
            <div>
              <div className="cs-section-head">
                <h3>Clientes</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#4ade80' }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#4ade80', animation: 'pulse 2s infinite' }} />
                    Live
                  </span>
                  <button className="cs-link-btn" type="button" onClick={loadAdminCustomers}>Refrescar</button>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
                <input
                  className="cs-field"
                  value={adminCustomersQ}
                  onChange={(e) => setAdminCustomersQ(e.target.value)}
                  placeholder="Buscar por usuario, empresa o email…"
                />
                <button className="cs-btn" type="button" onClick={loadAdminCustomers}>Buscar</button>
              </div>
              <div style={{ maxHeight: 420, overflow: 'auto' }}>
                <table className="cs-table">
                  <thead>
                    <tr>
                      <th>Usuario</th>
                      <th>Empresa</th>
                      <th>Email</th>
                      <th>País</th>
                      <th>Saldo</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminCustomers.length === 0 ? (
                      <tr><td colSpan="6" className="cs-muted">No hay clientes todavía.</td></tr>
                    ) : (
                      adminCustomers.map((c) => (
                        <tr
                          key={c.id}
                          style={{ cursor: 'pointer', background: adminSelectedCustomer?.id === c.id ? 'rgba(249,115,22,0.18)' : 'transparent' }}
                          onClick={() => {
                            setAdminStatusMsg('');
                            loadAdminCustomerDetail(c.id);
                          }}
                        >
                          <td><strong>{c.username}</strong></td>
                          <td>{c.company || '—'}</td>
                          <td>{c.email || '—'}</td>
                          <td>{c.country || '—'}</td>
                          <td>${Number(c.balance_usd || 0).toFixed(2)}</td>
                          <td>
                            <span className={`cs-tag ${String(c.status || 'active') === 'active' ? 'cs-tag-new' : 'cs-tag-danger'}`}>
                              {c.status || 'active'}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <div className="cs-section-head">
                <h3>Detalle del cliente</h3>
              </div>
              {!adminSelectedCustomer ? (
                <p className="cs-muted">Selecciona un cliente en la lista para ver sus detalles y gestionar su saldo.</p>
              ) : (
                <>
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>Usuario</div>
                    <div style={{ fontSize: 18, fontWeight: 700 }}>{adminSelectedCustomer.username}</div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 10, marginBottom: 16, fontSize: 13 }}>
                    <div><span className="cs-muted">Empresa</span><br /><strong>{adminSelectedCustomer.company || '—'}</strong></div>
                    <div><span className="cs-muted">Nombre</span><br /><strong>{[adminSelectedCustomer.first_name, adminSelectedCustomer.last_name].filter(Boolean).join(' ') || '—'}</strong></div>
                    <div><span className="cs-muted">Email</span><br /><strong>{adminSelectedCustomer.email || '—'}</strong></div>
                    <div><span className="cs-muted">País</span><br /><strong>{adminSelectedCustomer.country || '—'}</strong></div>
                    <div><span className="cs-muted">Saldo</span><br /><strong>${Number(adminSelectedCustomer.balance_usd || 0).toFixed(2)}</strong></div>
                    <div><span className="cs-muted">Estado</span><br />
                      <span className={`cs-tag ${String(adminSelectedCustomer.status || 'active') === 'active' ? 'cs-tag-new' : 'cs-tag-danger'}`}>
                        {adminSelectedCustomer.status || 'active'}
                      </span>
                    </div>
                  </div>

                  <div className="cs-topup-card" style={{ marginBottom: 16 }}>
                    <div className="cs-topup-head">
                      <h3 style={{ margin: 0 }}>Agregar saldo a este cliente</h3>
                      <p style={{ marginTop: 4, fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>Topup manual (no pasa por OxaPay).</p>
                    </div>
                    <div className="cs-topup-body">
                      <div className="cs-topup-amount">
                        <div className="sym">$</div>
                        <input
                          value={adminTopupAmount}
                          onChange={(e) => setAdminTopupAmount(e.target.value)}
                          placeholder="Monto en USD"
                          inputMode="decimal"
                        />
                      </div>
                      <div className="cs-topup-summary">
                        <div className="row"><span>Nuevo saldo aprox.</span><strong>${(Number(adminSelectedCustomer.balance_usd || 0) + Number(adminTopupAmount || 0)).toFixed(2)}</strong></div>
                      </div>
                      <div style={{ marginTop: 10, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <button className="cs-btn cs-btn-primary" type="button" onClick={adminDoTopup}>Aplicar recarga</button>
                      </div>
                    </div>
                  </div>

                  <div className="cs-topup-card" style={{ marginBottom: 16, border: '1px solid rgba(251,191,36,0.35)' }}>
                    <div className="cs-topup-head">
                      <h3 style={{ margin: 0 }}>Fijar saldo (corrección)</h3>
                      <p style={{ marginTop: 4, fontSize: 12, color: 'rgba(180,180,180,0.9)' }}>
                        Establece el saldo <strong>exacto</strong> en USD. El cliente lo verá al instante en su panel (mismo <code>balance_usd</code>). No suma bono de lealtad. Queda registro en “Últimas recargas” con el delta.
                      </p>
                    </div>
                    <div className="cs-topup-body">
                      <div className="cs-topup-amount">
                        <div className="sym">$</div>
                        <input
                          value={adminSetBalanceExact}
                          onChange={(e) => setAdminSetBalanceExact(e.target.value)}
                          placeholder="Nuevo saldo total"
                          inputMode="decimal"
                        />
                      </div>
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.9)', marginBottom: 6 }}>Motivo (opcional)</div>
                        <input
                          className="cs-field"
                          style={{ width: '100%', maxWidth: 420 }}
                          value={adminSetBalanceNote}
                          onChange={(e) => setAdminSetBalanceNote(e.target.value)}
                          placeholder="Ej.: error de acreditación OxaPay"
                        />
                      </div>
                      <div style={{ marginTop: 12, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <button className="cs-btn cs-btn-primary" type="button" onClick={adminApplySetBalance} style={{ background: 'rgba(245,158,11,0.25)', border: '1px solid rgba(251,191,36,0.5)' }}>
                          Guardar nuevo saldo
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="cs-card" style={{ marginBottom: 16 }}>
                    <h3 style={{ marginTop: 0 }}>Estado del cliente</h3>
                    <p className="cs-muted" style={{ marginBottom: 10 }}>Puedes suspender el acceso de este cliente al panel o reactivarlo.</p>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <button
                        className="cs-btn"
                        type="button"
                        style={{ border: '1px solid rgba(239,68,68,0.7)', color: 'rgb(248,113,113)' }}
                        onClick={() => adminChangeStatus('suspended')}
                      >
                        Suspender cliente
                      </button>
                      <button
                        className="cs-btn"
                        type="button"
                        style={{ border: '1px solid rgba(34,197,94,0.7)', color: 'rgb(74,222,128)' }}
                        onClick={() => adminChangeStatus('active')}
                      >
                        Reactivar cliente
                      </button>
                    </div>
                    {adminStatusMsg ? (
                      <div style={{ marginTop: 12 }} className={adminOutboundNoticeClass(adminStatusMsg)}>
                        {adminStatusMsg}
                      </div>
                    ) : null}
                  </div>

                  <div className="cs-card" style={{ marginBottom: 16 }}>
                    <h3 style={{ marginTop: 0 }}>Invoices OxaPay (este cliente)</h3>
                    {(!adminSelectedCustomer.oxapay_invoices || adminSelectedCustomer.oxapay_invoices.length === 0) ? (
                      <p className="cs-muted">Sin invoices OxaPay recientes.</p>
                    ) : (
                      <table className="cs-table">
                        <thead>
                          <tr>
                            <th>Track ID</th>
                            <th>USD</th>
                            <th>Estado</th>
                            <th>En saldo</th>
                            <th>Fecha</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {adminSelectedCustomer.oxapay_invoices.map((inv) => {
                            const credited = Boolean(inv.balance_credited === true || inv.balance_credited === 1);
                            return (
                              <tr key={inv.track_id || inv.id}>
                                <td style={{ fontSize: 11, maxWidth: 140 }} title={inv.track_id}>{inv.track_id}</td>
                                <td>${Number(inv.amount_usd || 0).toFixed(2)}</td>
                                <td>{inv.status || '—'}</td>
                                <td>{credited ? 'Sí' : 'No'}</td>
                                <td style={{ fontSize: 12 }}>{inv.created_at ? new Date(inv.created_at).toLocaleString() : '—'}</td>
                                <td>
                                  {!credited && (
                                    <button className="cs-btn cs-btn-primary" type="button" style={{ padding: '6px 10px' }} onClick={() => adminCreditOxapayInvoice(inv.track_id, adminSelectedCustomer.id)}>
                                      Acreditar
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>

                  <div className="cs-card">
                    <h3 style={{ marginTop: 0 }}>Últimas recargas</h3>
                    {(!adminSelectedCustomer.topups || adminSelectedCustomer.topups.length === 0) ? (
                      <p className="cs-muted">Este cliente aún no tiene recargas registradas.</p>
                    ) : (
                      <table className="cs-table">
                        <thead>
                          <tr>
                            <th>Fecha</th>
                            <th>Monto (USD)</th>
                            <th>Nota</th>
                          </tr>
                        </thead>
                        <tbody>
                          {adminSelectedCustomer.topups.map((t) => (
                            <tr key={t.id}>
                              <td>{t.created_at}</td>
                              <td>${Number(t.amount_usd || 0).toFixed(2)}</td>
                              <td>{t.note || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>
          </>
        )}

        {active === 'account-profile' && (
          <section className="cs-card cs-profile-form" style={{ marginTop: 16 }}>
            <p style={{ color: 'rgba(229,231,235,0.6)', fontSize: 12, marginBottom: 8 }}>My Account / My Profile</p>
            <h3 style={{ marginTop: 0, marginBottom: 20, color: 'rgba(229,231,235,0.9)', fontWeight: 600 }}>User Profile</h3>
            {!profileData ? (
              <p className="cs-muted">Cargando perfil…</p>
            ) : (
              <form onSubmit={(e) => e.preventDefault()} style={{ maxWidth: 720 }}>
                {[
                  { key: 'account_number', label: 'Account Number', required: false },
                  { key: 'company', label: 'Company', required: false },
                  { key: 'first_name', label: 'First Name*', required: true },
                  { key: 'last_name', label: 'Last Name', required: false },
                  { key: 'telephone1', label: 'Telephone 1', required: false },
                  { key: 'telephone2', label: 'Telephone 2', required: false },
                  { key: 'email', label: 'Email*', required: true },
                  { key: 'address1', label: 'Address 1', required: false },
                  { key: 'address2', label: 'Address 2', required: false },
                  { key: 'city', label: 'City', required: false },
                  { key: 'province_state', label: 'Province/State', required: false },
                  { key: 'zip_postal_code', label: 'Zip/Postal Code', required: false },
                  { key: 'country', label: 'Country', required: false, type: 'select', options: ['', 'INDIA', 'United States', 'Mexico', 'Spain', 'Colombia', 'Argentina', 'Chile', 'Peru', 'Ecuador'] },
                  { key: 'timezone', label: 'Timezone', required: false, type: 'select', options: ['', 'Europe/Madrid', 'Europe/Sarajevo', 'America/New_York', 'America/Mexico_City', 'America/Bogota', 'America/Argentina/Buenos_Aires', 'Europe/London', 'UTC'] },
                  { key: 'fax_number', label: 'Fax Number', required: false },
                ].map(({ key, label, required, type, options }) => (
                  <div key={key} className="cs-profile-row">
                    <label className="cs-profile-label" style={{ flex: '0 0 180px' }}>{label}</label>
                    {type === 'select' ? (
                      <select
                        className="cs-field"
                        value={profileForm[key] || ''}
                        onChange={(e) => setProfileForm((f) => ({ ...f, [key]: e.target.value }))}
                        style={{ flex: 1, maxWidth: 320 }}
                      >
                        {options.map((opt) => (
                          <option key={opt} value={opt}>{opt || '—'}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type={key === 'email' ? 'email' : 'text'}
                        className="cs-field"
                        value={profileForm[key] || ''}
                        onChange={(e) => setProfileForm((f) => ({ ...f, [key]: e.target.value }))}
                        required={required}
                        style={{ flex: 1, maxWidth: 320 }}
                      />
                    )}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 12, marginTop: 24, justifyContent: 'flex-start' }}>
                  <button
                    type="button"
                    className="cs-btn cs-btn-primary cs-btn-red"
                    disabled={profileSaving}
                    onClick={async () => {
                      setProfileSaving(true);
                      setAccountMsg('');
                      try {
                        const res = await fetch(`${API}/users/me`, {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                          body: JSON.stringify(profileForm),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok) { setAccountMsg(data.error || 'Error'); setProfileSaving(false); return; }
                        setProfileData(data.user);
                        setAccountMsg('Perfil guardado correctamente.');
                      } catch {
                        setAccountMsg('Error de conexión.');
                      }
                      setProfileSaving(false);
                    }}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="cs-btn"
                    onClick={() => { loadProfile(); setAccountMsg(''); }}
                  >
                    Cancel
                  </button>
                </div>
                {accountMsg && <p className={accountMsg.includes('guardado') ? 'cs-msg-ok' : 'cs-msg-err'} style={{ marginTop: 12 }}>{accountMsg}</p>}
              </form>
            )}
          </section>
        )}

        {active === 'account-sipdevices' && (() => {
          const sipHost = settings?.sip?.defaultServer || settings?.sip?.host || '';
          const copy = (text, label) => {
            if (!text) return;
            Promise.resolve(navigator.clipboard?.writeText(String(text)))
              .then(() => toast(`${label} copiado`, 'ok'))
              .catch(() => toast('No se pudo copiar', 'warn'));
          };
          const q = (sipQ || '').trim().toLowerCase();
          const rows = (sipDevices || []).filter((d) => !q
            || String(d.sip_username || '').toLowerCase().includes(q)
            || String(d.caller_name || '').toLowerCase().includes(q)
            || String(d.caller_number || '').toLowerCase().includes(q));
          const activeCount = (sipDevices || []).filter((d) => !(d.status === 0 || d.status === '0')).length;
          const selectedCount = Object.keys(sipSelected).filter((k) => sipSelected[k]).length;
          const openCreate = () => {
            setAccountMsg('');
            const owner = user?.username || '';
            setSipEditing(null);
            setSipEdit((p) => ({
              ...p,
              sip_username: owner,
              caller_name: owner,
              caller_number: '',
              sip_password: '',
              status: true,
              voicemail: true,
              sip_server: sipHost,
              code: '',
              mail_to: '',
              attach_file: true,
              local_after_email: true,
              send_all_message: true,
            }));
            setSipModalOpen(true);
          };
          const openEdit = (d, vm, st) => {
            setAccountMsg('');
            setSipEditing(d);
            setSipEdit((p) => ({
              ...p,
              sip_username: d.sip_username || '',
              sip_password: d.sip_password || '',
              caller_name: d.caller_name || d.sip_username || '',
              caller_number: d.caller_number || '',
              voicemail: vm,
              status: st,
              sip_server: d.sip_server || sipHost,
            }));
            setSipModalOpen(true);
          };
          const saveDevice = async () => {
            setAccountMsg('');
            try {
              const payload = {
                sip_username: sipEdit.sip_username,
                sip_password: sipEdit.sip_password,
                caller_name: sipEdit.caller_name,
                caller_number: sipEdit.caller_number,
                voicemail: !!sipEdit.voicemail,
                status: !!sipEdit.status,
                sip_server: sipEdit.sip_server,
              };
              const url = sipEditing ? `${API}/sip-devices/${sipEditing.id}` : `${API}/sip-devices`;
              const method = sipEditing ? 'PUT' : 'POST';
              const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify(payload),
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) { setAccountMsg(data.error || 'Error'); return; }
              setSipModalOpen(false);
              loadSipDevices();
              setAccountMsg('Guardado correctamente.');
            } catch {
              setAccountMsg('Error de conexión.');
            }
          };
          const deleteSelected = async () => {
            const ids = Object.keys(sipSelected).filter((k) => sipSelected[k]);
            if (ids.length === 0) { setAccountMsg('Selecciona al menos 1 registro.'); return; }
            if (!confirm(`¿Eliminar ${ids.length} dispositivo(s)?`)) return;
            for (const id of ids) {
              await fetch(`${API}/sip-devices/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
            }
            setSipSelected({});
            loadSipDevices();
          };
          const field = (label, control, hint) => (
            <label className="cs-dev-field">
              <span>{label}</span>
              {control}
              {hint && <small>{hint}</small>}
            </label>
          );
          const boolSelect = (key) => (
            <select className="cs-field" value={sipEdit[key] ? 'True' : 'False'} onChange={(e) => setSipEdit((p) => ({ ...p, [key]: e.target.value === 'True' }))}>
              <option>True</option>
              <option>False</option>
            </select>
          );

          return (
            <section className="cs-card cs-devices">
              <div className="cs-section-head">
                <h3>Dispositivos SIP</h3>
                <span className="cs-stage-pill">{activeCount} activo{activeCount === 1 ? '' : 's'} · {(sipDevices || []).length} en total</span>
              </div>

              {sipHost && (
                <div className="cs-dev-connect">
                  <div>
                    <span className="cs-dev-connect-label">Servidor para MicroSIP</span>
                    <strong className="cs-dev-connect-host">{sipHost}</strong>
                  </div>
                  <p>Pon este valor en <em>SIP Server</em> y <em>Domain</em>, con el usuario y la contraseña de tu dispositivo. No uses el host del proveedor de salida.</p>
                  <button type="button" className="cs-btn" onClick={() => copy(sipHost, 'Servidor')}>Copiar servidor</button>
                </div>
              )}

              <div className="cs-dev-toolbar">
                <div className="cs-dev-actions">
                  <button type="button" className="cs-btn cs-btn-primary" onClick={openCreate}>+ Nuevo dispositivo</button>
                  <button type="button" className="cs-btn cs-btn-danger" disabled={selectedCount === 0} onClick={deleteSelected}>
                    Eliminar{selectedCount ? ` (${selectedCount})` : ''}
                  </button>
                </div>
                <div className="cs-dev-actions">
                  <button className="cs-link-btn" type="button" onClick={loadSipDevices}>Refrescar</button>
                  <input className="cs-field cs-dev-search" placeholder="Buscar usuario o número" value={sipQ} onChange={(e) => setSipQ(e.target.value)} />
                </div>
              </div>

              {accountMsg && <p className={accountMsg.includes('correctamente') || accountMsg.includes('Guardado') ? 'cs-msg-ok' : 'cs-msg-err'}>{accountMsg}</p>}

              <div className="cs-dev-tablewrap">
                <table className="cs-table cs-dev-table">
                  <thead>
                    <tr>
                      <th className="cs-dev-check"><input type="checkbox" aria-label="Seleccionar todos" onChange={(e) => {
                        const checked = e.target.checked;
                        const next = {};
                        (sipDevices || []).forEach((d) => { next[String(d.id)] = checked; });
                        setSipSelected(next);
                      }} /></th>
                      <th>Usuario</th>
                      <th>Contraseña</th>
                      <th>Nombre</th>
                      <th>Número</th>
                      <th>Creado</th>
                      <th>Modificado</th>
                      <th>Buzón</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((d) => {
                      const created = d.created_at ? new Date(d.created_at).toLocaleString() : '—';
                      const modified = d.modified_at ? new Date(d.modified_at).toLocaleString() : '—';
                      const vm = !(d.voicemail === 0 || d.voicemail === '0');
                      const st = !(d.status === 0 || d.status === '0');
                      return (
                        <tr key={d.id} className={st ? '' : 'is-off'}>
                          <td className="cs-dev-check"><input type="checkbox" aria-label={`Seleccionar ${d.sip_username}`} checked={!!sipSelected[String(d.id)]} onChange={(e) => setSipSelected((s) => ({ ...s, [String(d.id)]: e.target.checked }))} /></td>
                          <td>
                            <button type="button" className="cs-dev-user" onClick={() => openEdit(d, vm, st)} title="Editar dispositivo">
                              {d.sip_username || '—'}
                            </button>
                            {d.sip_username && (
                              <button type="button" className="cs-dev-copy" onClick={() => copy(d.sip_username, 'Usuario')} aria-label="Copiar usuario" title="Copiar usuario">⧉</button>
                            )}
                          </td>
                          <td className="cs-dev-mono">{d.sip_password ? String(d.sip_password) : '—'}</td>
                          <td>{d.caller_name || '—'}</td>
                          <td className="cs-dev-mono">{d.caller_number || '—'}</td>
                          <td className="cs-dev-date">{created}</td>
                          <td className="cs-dev-date">{modified}</td>
                          <td>{vm ? <span className="cs-tag">Sí</span> : <span className="cs-muted">—</span>}</td>
                          <td>
                            <button
                              type="button"
                              className={`cs-switch${st ? ' is-on' : ''}`}
                              role="switch"
                              aria-checked={st}
                              aria-label={st ? 'Desactivar dispositivo' : 'Activar dispositivo'}
                              onClick={() => toggleSipStatus(d, !st)}
                              title={st ? 'Desactivar (no podrá hacer llamadas)' : 'Activar (este será el único que podrá hacer llamadas)'}
                            >
                              <span className="cs-switch-knob" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {rows.length === 0 && (
                  <div className="cs-dev-empty">
                    <strong>{(sipDevices || []).length === 0 ? 'Aún no hay dispositivos SIP' : 'Sin resultados'}</strong>
                    <span>{(sipDevices || []).length === 0 ? 'Crea uno para registrar MicroSIP y hacer llamadas desde tu saldo.' : 'Prueba con otro usuario o número.'}</span>
                    {(sipDevices || []).length === 0 && <button type="button" className="cs-btn cs-btn-primary" onClick={openCreate}>+ Nuevo dispositivo</button>}
                  </div>
                )}
              </div>

              {sipModalOpen && (
                <>
                  <div className="cs-modal-back" onClick={() => setSipModalOpen(false)} />
                  <div className="cs-modal cs-dev-modal" role="dialog" aria-modal="true" aria-label={sipEditing ? 'Editar dispositivo SIP' : 'Nuevo dispositivo SIP'}>
                    <div className="cs-modal-head">
                      <h4>{sipEditing ? 'Editar dispositivo SIP' : 'Nuevo dispositivo SIP'}</h4>
                      <button type="button" className="cs-modal-x" onClick={() => setSipModalOpen(false)} aria-label="Cerrar">×</button>
                    </div>
                    <div className="cs-dev-modal-grid">
                      <div className="cs-dev-panel">
                        <div className="cs-dev-panel-title">Datos del dispositivo</div>
                        {field('Servidor / Dominio', (
                          <input
                            className="cs-field"
                            value={sipEdit.sip_server}
                            onChange={(e) => setSipEdit((p) => ({ ...p, sip_server: e.target.value }))}
                            readOnly={!!(settings?.sip?.defaultServer)}
                            placeholder="Ej. novadialer.com"
                            title={settings?.sip?.defaultServer ? 'Servidor configurado por el sistema (tu dominio)' : ''}
                          />
                        ), settings?.sip?.defaultServer ? 'Úsalo en MicroSIP como SIP Server y Domain.' : '')}
                        {field('Usuario *', <input className="cs-field" value={sipEdit.sip_username} onChange={(e) => setSipEdit((p) => ({ ...p, sip_username: e.target.value }))} />)}
                        {field('Contraseña *', <input className="cs-field" value={sipEdit.sip_password} onChange={(e) => setSipEdit((p) => ({ ...p, sip_password: e.target.value }))} />, 'Mejor solo letras y números: los símbolos como ; # = pueden romper la configuración de Asterisk.')}
                        {field('Nombre del Caller ID', <input className="cs-field" value={sipEdit.caller_name} onChange={(e) => setSipEdit((p) => ({ ...p, caller_name: e.target.value }))} />)}
                        {field('Número del Caller ID', <input className="cs-field" inputMode="numeric" autoComplete="off" placeholder="16097822030" value={sipEdit.caller_number} onChange={(e) => setSipEdit((p) => ({ ...p, caller_number: e.target.value.replace(/\D/g, '') }))} />, 'Solo dígitos: al pegar o escribir se quitan espacios, guiones, paréntesis y el +.')}
                        {field('Estado', (
                          <select className="cs-field" value={sipEdit.status ? 'Active' : 'Inactive'} onChange={(e) => setSipEdit((p) => ({ ...p, status: e.target.value === 'Active' }))}>
                            <option value="Active">Activo</option>
                            <option value="Inactive">Inactivo</option>
                          </select>
                        ))}
                        {field('Código', <input className="cs-field" value={sipEdit.code} onChange={(e) => setSipEdit((p) => ({ ...p, code: e.target.value }))} />)}
                      </div>
                      <div className="cs-dev-panel">
                        <div className="cs-dev-panel-title">Buzón de voz</div>
                        {field('Activar', boolSelect('voicemail'))}
                        {field('Contraseña del buzón', <input className="cs-field" value={sipEdit.voicemail ? (sipEdit.sip_password || '') : ''} readOnly />)}
                        {field('Enviar a (email)', <input className="cs-field" value={sipEdit.mail_to} onChange={(e) => setSipEdit((p) => ({ ...p, mail_to: e.target.value }))} />)}
                        {field('Adjuntar archivo', boolSelect('attach_file'))}
                        {field('Conservar copia local', boolSelect('local_after_email'))}
                        {field('Enviar todos los mensajes', boolSelect('send_all_message'))}
                      </div>
                    </div>
                    <div className="cs-modal-foot">
                      <button type="button" className="cs-btn cs-btn-primary" onClick={saveDevice}>Guardar</button>
                      <button type="button" className="cs-link-btn" onClick={() => setSipModalOpen(false)}>Cerrar</button>
                    </div>
                  </div>
                </>
              )}
            </section>
          );
        })()}

        {active === 'admin-cdr' && isStaff && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <div className="cs-section-head">
              <h3>CDR Global — Llamadas de todos los clientes</h3>
              <button className="cs-link-btn" type="button" onClick={() => loadAdminCdr(1)} disabled={adminCdrLoading}>
                {adminCdrLoading ? 'Cargando…' : 'Refrescar'}
              </button>
            </div>
            {/* Filtros */}
            <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Usuario / SIP</label>
                <input className="cs-field" style={{ width: 160 }} placeholder="ej: medinax6" value={adminCdrUser}
                  onChange={(e) => setAdminCdrUser(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && loadAdminCdr(1)} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Número destino</label>
                <input className="cs-field" style={{ width: 160 }} placeholder="ej: 18003472683" value={adminCdrDest}
                  onChange={(e) => setAdminCdrDest(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && loadAdminCdr(1)} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Últimos (días)</label>
                <select className="cs-field" style={{ width: 110 }} value={adminCdrDays} onChange={(e) => setAdminCdrDays(e.target.value)}>
                  <option value="">Todos</option>
                  <option value="1">Hoy</option>
                  <option value="7">7 días</option>
                  <option value="30">30 días</option>
                  <option value="90">90 días</option>
                  <option value="365">1 año</option>
                </select>
              </div>
              <button className="cs-btn" type="button" onClick={() => loadAdminCdr(1)} disabled={adminCdrLoading}>Buscar</button>
            </div>
            {adminCdrError && (
              <p style={{ color: '#f87171', marginBottom: 10, fontSize: 13 }}>⚠ {adminCdrError}</p>
            )}
            {/* Tabla */}
            <div style={{ maxHeight: 520, overflow: 'auto' }}>
              <table className="cs-table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Usuario</th>
                    <th>SIP</th>
                    <th>Caller ID</th>
                    <th>Destino</th>
                    <th>Duración</th>
                    <th>Cobrado</th>
                    <th>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {adminCdrLoading ? (
                    <tr><td colSpan="8" className="cs-muted">Cargando…</td></tr>
                  ) : adminCdrRows.length === 0 ? (
                    <tr><td colSpan="8" className="cs-muted">Sin resultados. Ajusta los filtros y presiona Buscar.</td></tr>
                  ) : adminCdrRows.map((r) => {
                    const dt = new Date(r.created_at);
                    const dateStr = `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')} ${String(dt.getHours()).padStart(2,'0')}:${String(dt.getMinutes()).padStart(2,'0')}`;
                    const dur = r.duration != null ? `${Math.floor(r.duration/60)}:${String(r.duration%60).padStart(2,'0')}` : '—';
                    const disp = String(r.disposition || '').toUpperCase();
                    const isAnswered = disp === 'ANSWERED' || disp === 'ANSWER';
                    return (
                      <tr key={r.id}>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{dateStr}</td>
                        <td><strong>{r.username || r.sip_username || '—'}</strong></td>
                        <td style={{ fontSize: 12, color: 'rgba(229,231,235,0.6)' }}>{r.sip_username || '—'}</td>
                        <td style={{ fontSize: 12 }}>{r.caller_id || '—'}</td>
                        <td>{r.destination || '—'}</td>
                        <td>{dur}</td>
                        <td>${Number(r.credit_used || 0).toFixed(4)}</td>
                        <td>
                          <span className={`cs-tag ${isAnswered ? 'cs-tag-new' : 'cs-tag-danger'}`} style={{ fontSize: 11 }}>
                            {disp || 'UNKNOWN'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {/* Paginación */}
            {adminCdrTotal > ADMIN_CDR_LIMIT && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
                <span style={{ fontSize: 12, color: 'rgba(229,231,235,0.6)' }}>
                  Mostrando {(adminCdrPage - 1) * ADMIN_CDR_LIMIT + 1}–{Math.min(adminCdrPage * ADMIN_CDR_LIMIT, adminCdrTotal)} de {adminCdrTotal}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="cs-btn" type="button" disabled={adminCdrPage <= 1}
                    onClick={() => loadAdminCdr(adminCdrPage - 1)}>← Anterior</button>
                  <button className="cs-btn" type="button" disabled={adminCdrPage * ADMIN_CDR_LIMIT >= adminCdrTotal}
                    onClick={() => loadAdminCdr(adminCdrPage + 1)}>Siguiente →</button>
                </div>
              </div>
            )}
          </section>
        )}

        {active === 'account-changepassword' && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>Change Password</h3>
            <p style={{ color: 'rgba(229,231,235,0.6)', marginBottom: 16 }}>Introduce tu contraseña actual y la nueva (mínimo 6 caracteres).</p>
            <div style={{ display: 'grid', gap: 12, maxWidth: 360 }}>
              <input className="cs-field" type="password" placeholder="Contraseña actual" value={changePw.current} onChange={(e) => setChangePw((p) => ({ ...p, current: e.target.value }))} />
              <input className="cs-field" type="password" placeholder="Nueva contraseña" value={changePw.new} onChange={(e) => setChangePw((p) => ({ ...p, new: e.target.value }))} />
              <input className="cs-field" type="password" placeholder="Repetir nueva contraseña" value={changePw.confirm} onChange={(e) => setChangePw((p) => ({ ...p, confirm: e.target.value }))} />
              <button
                className="cs-btn cs-btn-primary"
                type="button"
                onClick={async () => {
                  setAccountMsg('');
                  if (changePw.new !== changePw.confirm) { setAccountMsg('La nueva contraseña y la repetición no coinciden.'); return; }
                  if (changePw.new.length < 6) { setAccountMsg('La nueva contraseña debe tener al menos 6 caracteres.'); return; }
                  try {
                    const res = await fetch(`${API}/users/change-password`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                      body: JSON.stringify({ current_password: changePw.current, new_password: changePw.new }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) { setAccountMsg(data.error || 'Error'); return; }
                    setChangePw({ current: '', new: '', confirm: '' });
                    setAccountMsg('Contraseña actualizada correctamente.');
                  } catch {
                    setAccountMsg('Error de conexión.');
                  }
                }}
              >
                Cambiar contraseña
              </button>
            </div>
            {accountMsg && <p className={accountMsg.includes('actualizada') ? 'cs-msg-ok' : 'cs-msg-err'} style={{ marginTop: 12 }}>{accountMsg}</p>}
          </section>
        )}

        {/* ── RESELLER USER DASHBOARD ───────────────────────────────────── */}
        {active === 'reseller-dashboard' && isReseller && !user?.isAdmin && (
          <section style={{ marginTop: 0 }}>
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 13, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Reseller Panel</div>
              <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>Dashboard</h2>
            </div>

            {/* KPI cards */}
            <div className="cs-kpi-grid" {...kpiTilt} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 14, marginBottom: 20 }}>
              <div className="cs-kpi cs-kpi-color cs-kpi-usa-flag">
                <div className="cs-kpi-top">
                  <div className="label">Balance</div>
                  <div className="cs-kpi-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
                  </div>
                </div>
                <div className="value"><CountUp value={`$${kpiBalance}`} /></div>
                <div className="hint">USD disponible</div>
              </div>

              <button type="button" className="cs-kpi cs-kpi-color cs-kpi-usa-flag" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => { setActive('reseller-calls'); loadCalls(); }}>
                <div className="cs-kpi-top">
                  <div className="label">Llamadas hoy</div>
                  <div className="cs-kpi-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3 5.2 2 2 0 0 1 5 3h3a2 2 0 0 1 2 1.7c.2 1 .5 2.1.9 3a2 2 0 0 1-.5 2.1L9.9 11a16 16 0 0 0 3.1 3.1l1.2-1.2a2 2 0 0 1 2.1-.5c.9.4 2 .7 3 .9A2 2 0 0 1 22 16.9Z"/></svg>
                  </div>
                </div>
                <div className="value">{callsLoaded ? <CountUp value={kpis.today} /> : <span className="cs-skel cs-skel-num" />}</div>
                <div className="hint">Clic para ver logs</div>
              </button>

              <button type="button" className="cs-kpi cs-kpi-color cs-kpi-usa-flag" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => { setActive('billing'); loadBilling(); }}>
                <div className="cs-kpi-top">
                  <div className="label">Total llamadas</div>
                  <div className="cs-kpi-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
                  </div>
                </div>
                <div className="value"><CountUp value={kpis.total} /></div>
                <div className="hint">Clic para recargar</div>
              </button>
            </div>

            {/* Banner saldo bajo */}
            {monthlyMin > 0 && monthlyConsumption < monthlyMin && (
              <div style={{ background: 'linear-gradient(135deg,#7c2d12,#431407)', border: '1px solid rgba(251,146,60,0.4)', borderRadius: 14, padding: '14px 20px', marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 700, color: '#fb923c', fontSize: 14, marginBottom: 3 }}>⚠ Consumo mensual bajo</div>
                  <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.8)' }}>
                    Este mes: <strong>${monthlyConsumption.toFixed(2)}</strong> de <strong>${monthlyMin.toFixed(2)}</strong> mínimo requerido
                  </div>
                </div>
                <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={() => { setActive('billing'); loadBilling(); }} style={{ whiteSpace: 'nowrap', padding: '8px 16px' }}>
                  Recargar saldo
                </button>
              </div>
            )}

            {/* Quick actions */}
            <div className="cs-card" style={{ marginBottom: 18, padding: '16px 20px' }}>
              <div style={{ fontWeight: 600, marginBottom: 14, fontSize: 14, color: 'rgba(229,231,235,0.9)' }}>Acciones rápidas</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={() => { setActive('billing'); loadBilling(); }} style={{ padding: '10px 20px', fontWeight: 700 }}>
                  Recargar saldo
                </button>
                <button className="cs-btn" type="button" onClick={() => setActive('reseller-domain')} style={{ padding: '10px 20px' }}>
                  Domain Manager / SIP
                </button>
                <button className="cs-btn" type="button" onClick={() => { setActive('reseller-clients'); loadResellerClients(); }} style={{ padding: '10px 20px' }}>
                  Mis Clientes
                </button>
                <button className="cs-btn" type="button" onClick={() => { setActive('reseller-calls'); loadCalls(); }} style={{ padding: '10px 20px' }}>
                  Ver Call Logs
                </button>
              </div>
            </div>

            {/* Recent calls preview */}
            <div className="cs-card" style={{ padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Últimas llamadas</div>
                <button className="cs-link-btn" type="button" onClick={() => { setActive('reseller-calls'); loadCalls(); }}>Ver todas →</button>
              </div>
              {calls.length === 0 ? (
                <p className="cs-muted" style={{ margin: 0 }}>Aún no hay llamadas registradas.</p>
              ) : (
                <table className="cs-table">
                  <thead>
                    <tr><th>Fecha</th><th>Destino</th><th>Duración</th><th>Cobrado</th><th>Estado</th></tr>
                  </thead>
                  <tbody>
                    {calls.slice(0, 8).map((c) => {
                      const dur = c.duration != null ? `${Math.floor(c.duration / 60)}:${String(c.duration % 60).padStart(2, '0')}` : '—';
                      const disp = String(c.disposition || c.status || '').toUpperCase();
                      const isAnswered = disp === 'ANSWERED' || disp === 'ANSWER';
                      return (
                        <tr key={c.id}>
                          <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{c.created_at ? new Date(c.created_at).toLocaleString() : '—'}</td>
                          <td>{c.phone || c.customer || '—'}</td>
                          <td>{dur}</td>
                          <td>${getCdrDisplayCredit(c, cdrDisplayMin, cdrChargeMin, false).toFixed(4)}</td>
                          <td><span className={`cs-tag ${isAnswered ? 'cs-tag-new' : 'cs-tag-danger'}`} style={{ fontSize: 11 }}>{disp || 'UNKNOWN'}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {/* ── RESELLER DOMAIN MANAGER ────────────────────────────────────── */}
        {active === 'reseller-domain' && isReseller && !user?.isAdmin && (
          <section style={{ marginTop: 0 }}>
            <div style={{ marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
              <div>
                <div style={{ fontSize: 13, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Reseller Panel</div>
                <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>Domain Manager</h2>
              </div>
              <span style={{ fontSize: 12, color: 'rgba(180,180,180,0.5)' }}>VoIP Entry Point Information.</span>
            </div>

            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <div className="cs-card" style={{ maxWidth: 540, width: '100%', textAlign: 'center', padding: '36px 32px' }}>
                {/* Globe icon */}
                <div style={{ width: 76, height: 76, borderRadius: '50%', background: 'rgba(249,115,22,0.12)', border: '1px solid rgba(249,115,22,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 18px', fontSize: 32 }}>
                  🌐
                </div>

                {/* Status badge */}
                {sipHostInfo.host ? (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.35)', borderRadius: 20, padding: '5px 16px', marginBottom: 20, fontSize: 12, color: '#4ade80', fontWeight: 700, letterSpacing: '0.06em' }}>
                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#4ade80', display: 'inline-block', boxShadow: '0 0 6px rgba(74,222,128,0.8)' }} />
                    ENDPOINT ACTIVE
                  </div>
                ) : (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: 20, padding: '5px 16px', marginBottom: 20, fontSize: 12, color: '#f87171', fontWeight: 700, letterSpacing: '0.06em' }}>
                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#f87171', display: 'inline-block' }} />
                    NOT CONFIGURED
                  </div>
                )}

                <h2 style={{ margin: '0 0 8px', fontSize: 22, fontWeight: 700 }}>Primary VoIP Domain</h2>
                <p style={{ color: 'rgba(180,180,180,0.8)', margin: '0 0 24px', fontSize: 13 }}>
                  Use this address to configure your SIP devices.
                </p>

                {sipHostInfo.host ? (
                  <>
                    {/* Domain display */}
                    <div
                      style={{ background: '#141414', border: '1px solid #1a1a1a', borderRadius: 10, padding: '14px 20px', fontFamily: 'monospace', fontSize: 17, fontWeight: 700, color: '#fdba74', marginBottom: 24, cursor: 'pointer', letterSpacing: '0.04em', wordBreak: 'break-all', transition: 'border-color 0.2s' }}
                      onClick={() => copyToClipboard(sipHostInfo.host)}
                      title="Clic para copiar"
                    >
                      {sipHostInfo.host}
                    </div>

                    {/* SIP details */}
                    <div style={{ background: '#0a1628', border: '1px solid #1a1a1a', borderRadius: 12, padding: '16px 20px', textAlign: 'left', marginBottom: 24 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(180,180,180,0.5)', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>🔗</span> SIP CONNECTION DETAILS
                      </div>
                      {[
                        ['Server / Host', sipHostInfo.host],
                        ['Port', sipHostInfo.port],
                        ['Protocol', sipHostInfo.protocol],
                      ].map(([label, value], i, arr) => (
                        <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: i < arr.length - 1 ? '1px solid #1a1a1a' : 'none' }}>
                          <span style={{ color: 'rgba(180,180,180,0.7)', fontSize: 13 }}>{label}</span>
                          <span style={{ cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'monospace', color: '#f5f5f4' }}
                            onClick={() => copyToClipboard(value)} title="Clic para copiar">
                            {value}
                          </span>
                        </div>
                      ))}
                    </div>

                    <button className="cs-btn cs-btn-primary" type="button" onClick={() => copyToClipboard(`Server: ${sipHostInfo.host}\nPort: ${sipHostInfo.port}\nProtocol: ${sipHostInfo.protocol}`)} style={{ marginBottom: 24, padding: '10px 22px' }}>
                      Copiar datos de conexión
                    </button>
                  </>
                ) : null}

                {/* SIP Credentials */}
                {sipDevices && sipDevices.length > 0 && (
                  <div style={{ marginTop: sipHostInfo.host ? 8 : 0 }}>
                    <div style={{ background: '#0a1628', border: '1px solid #1a1a1a', borderRadius: 12, padding: '16px 20px', textAlign: 'left', marginBottom: 24 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', color: 'rgba(180,180,180,0.5)', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>🔑</span> TUS CREDENCIALES SIP
                      </div>
                      {sipDevices.map((dev) => (
                        <div key={dev.id} style={{ marginBottom: sipDevices.length > 1 ? 16 : 0 }}>
                          {sipDevices.length > 1 && (
                            <div style={{ fontSize: 11, color: 'rgba(180,180,180,0.5)', marginBottom: 8, fontWeight: 600 }}>
                              {dev.name || dev.sip_username}
                              {(dev.status === 1 || dev.status === '1') && (
                                <span style={{ marginLeft: 8, color: '#4ade80', fontSize: 10 }}>● ACTIVO</span>
                              )}
                            </div>
                          )}
                          {[
                            ['SIP Username', dev.sip_username],
                            ['SIP Password', dev.sip_password],
                          ].map(([label, value], i) => (
                            <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: i === 0 ? '1px solid #1a1a1a' : 'none' }}>
                              <span style={{ color: 'rgba(180,180,180,0.7)', fontSize: 13 }}>{label}</span>
                              <span
                                style={{ cursor: 'pointer', fontWeight: 700, fontSize: 14, fontFamily: 'monospace', color: label === 'SIP Password' ? '#fbbf24' : '#f5f5f4' }}
                                onClick={() => copyToClipboard(value)}
                                title="Clic para copiar"
                              >
                                {value}
                              </span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                    <button
                      className="cs-btn"
                      type="button"
                      onClick={() => {
                        const dev = sipDevices[0];
                        copyToClipboard(`Server: ${sipHostInfo.host}\nPort: ${sipHostInfo.port}\nProtocol: ${sipHostInfo.protocol}\nSIP User: ${dev.sip_username}\nSIP Pass: ${dev.sip_password}`);
                      }}
                      style={{ marginBottom: 20, padding: '10px 22px' }}
                    >
                      Copiar todo (servidor + credenciales)
                    </button>
                  </div>
                )}

                {(!sipDevices || sipDevices.length === 0) && !sipHostInfo.host && (
                  <div style={{ background: '#141414', border: '1px solid #2e2e2e', borderRadius: 10, padding: '24px 20px', marginBottom: 24, color: 'rgba(180,180,180,0.6)', fontSize: 13 }}>
                    El administrador aún no ha configurado tu acceso SIP.<br />
                    <span style={{ fontSize: 12, marginTop: 6, display: 'block' }}>Contacta al soporte para obtener los datos de conexión.</span>
                  </div>
                )}

                <div style={{ fontSize: 10, color: 'rgba(180,180,180,0.3)', letterSpacing: '0.1em', fontWeight: 600 }}>
                  🔒 SECURE INFRASTRUCTURE NODE
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ── RESELLER: MIS CLIENTES ─────────────────────────────────────── */}
        {active === 'reseller-clients' && isReseller && !user?.isAdmin && (
          <section style={{ marginTop: 0 }}>
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 13, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Reseller Panel</div>
              <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>Mis Clientes</h2>
              <p style={{ margin: '6px 0 0', fontSize: 13, color: 'rgba(180,180,180,0.6)' }}>
                Crea cuentas para tus clientes y transfiéreles saldo desde tu propio balance.
              </p>
            </div>

            <div className="cs-card" style={{ marginBottom: 18, padding: '14px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.7)' }}>Tu balance disponible para transferir a clientes</div>
                <div style={{ fontSize: 22, fontWeight: 800 }}>${kpiBalance}</div>
              </div>
              <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={() => { setActive('billing'); loadBilling(); }} style={{ padding: '10px 20px', fontWeight: 700 }}>
                Recargar via OxaPay
              </button>
            </div>

            <div className="cs-card" style={{ marginBottom: 18, padding: '16px 20px' }}>
              <div style={{ fontWeight: 600, marginBottom: 12, fontSize: 14 }}>Crear cliente</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Usuario</label>
                  <input
                    className="cs-field"
                    value={resellerClientForm.username}
                    onChange={(e) => setResellerClientForm(f => ({ ...f, username: e.target.value }))}
                    placeholder="ej. cliente1"
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Contraseña</label>
                  <input
                    className="cs-field"
                    type="text"
                    value={resellerClientForm.password}
                    onChange={(e) => setResellerClientForm(f => ({ ...f, password: e.target.value }))}
                    placeholder="mínimo 6 caracteres"
                  />
                </div>
                <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={createResellerClient} style={{ padding: '10px 20px', fontWeight: 700 }}>
                  Crear cliente
                </button>
              </div>
              {resellerClientMsg && <div style={{ marginTop: 10, fontSize: 13 }}>{resellerClientMsg}</div>}
            </div>

            <div className="cs-card" style={{ padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Clientes ({resellerClients.length})</div>
                <button className="cs-link-btn" type="button" onClick={loadResellerClients}>Refrescar</button>
              </div>
              {resellerClients.length === 0 ? (
                <p className="cs-muted" style={{ margin: 0 }}>Aún no has creado clientes.</p>
              ) : (
                <table className="cs-table">
                  <thead>
                    <tr><th>Usuario</th><th>Balance</th><th>Estado</th><th>Creado</th><th>Acción</th></tr>
                  </thead>
                  <tbody>
                    {resellerClients.map((c) => {
                      const suspended = String(c.status).toLowerCase() === 'suspended';
                      return (
                        <Fragment key={c.id}>
                          <tr>
                            <td>{c.username}</td>
                            <td>${Number(c.balance_usd || 0).toFixed(2)}</td>
                            <td>
                              <span className={`cs-tag ${suspended ? 'cs-tag-danger' : 'cs-tag-new'}`} style={{ fontSize: 11 }}>
                                {suspended ? 'SUSPENDIDO' : 'ACTIVO'}
                              </span>
                            </td>
                            <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{c.created_at ? new Date(c.created_at).toLocaleString() : '—'}</td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <button className="cs-link-btn" type="button" onClick={() => openResellerClientTopup(c.id)}>
                                Agregar saldo
                              </button>
                              {' · '}
                              <button className="cs-link-btn" type="button" onClick={() => openResellerClientBalance(c)}>
                                Fijar saldo
                              </button>
                              {' · '}
                              <button className="cs-link-btn" type="button" onClick={() => openResellerClientEdit(c)}>
                                Editar
                              </button>
                              {' · '}
                              <button
                                className="cs-link-btn"
                                type="button"
                                style={{ color: suspended ? '#22c55e' : '#ef4444' }}
                                onClick={() => toggleResellerClientStatus(c.id, suspended ? 'active' : 'suspended')}
                              >
                                {suspended ? 'Reactivar' : 'Suspender'}
                              </button>
                            </td>
                          </tr>
                          {resellerClientTopupFor === c.id && (
                            <tr>
                              <td colSpan={5} style={{ background: 'rgba(0,0,0,0.2)', padding: '12px 16px' }}>
                                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                                  <div>
                                    <label style={{ display: 'block', fontSize: 12, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>
                                      Monto a transferir a {c.username} (USD)
                                    </label>
                                    <input
                                      className="cs-field"
                                      value={resellerClientTopupAmount}
                                      onChange={(e) => setResellerClientTopupAmount(e.target.value)}
                                      placeholder="ej. 25.00"
                                      inputMode="decimal"
                                    />
                                  </div>
                                  <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={() => submitResellerClientTopup(c.id)} style={{ padding: '10px 20px', fontWeight: 700 }}>
                                    Confirmar transferencia
                                  </button>
                                  <button className="cs-btn" type="button" onClick={() => setResellerClientTopupFor(null)} style={{ padding: '10px 16px' }}>
                                    Cancelar
                                  </button>
                                </div>
                                <div style={{ marginTop: 6, fontSize: 11, color: 'rgba(180,180,180,0.6)' }}>
                                  Se descuenta de tu balance (${kpiBalance}) y se acredita al de {c.username}.
                                </div>
                              </td>
                            </tr>
                          )}
                          {resellerClientBalanceFor === c.id && (
                            <tr>
                              <td colSpan={5} style={{ background: 'rgba(0,0,0,0.2)', padding: '12px 16px' }}>
                                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                                  <div>
                                    <label style={{ display: 'block', fontSize: 12, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>
                                      Fijar saldo de {c.username} en (USD)
                                    </label>
                                    <input
                                      className="cs-field"
                                      value={resellerClientBalanceValue}
                                      onChange={(e) => setResellerClientBalanceValue(e.target.value)}
                                      placeholder="ej. 50.00"
                                      inputMode="decimal"
                                    />
                                  </div>
                                  <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={() => submitResellerClientBalance(c.id)} style={{ padding: '10px 20px', fontWeight: 700 }}>
                                    Guardar saldo
                                  </button>
                                  <button className="cs-btn" type="button" onClick={() => setResellerClientBalanceFor(null)} style={{ padding: '10px 16px' }}>
                                    Cancelar
                                  </button>
                                </div>
                                <div style={{ marginTop: 6, fontSize: 11, color: 'rgba(180,180,180,0.6)' }}>
                                  Saldo actual: ${Number(c.balance_usd || 0).toFixed(2)}. Si subes el saldo, la diferencia se descuenta de tu balance (${kpiBalance}); si lo bajas, se te devuelve.
                                </div>
                              </td>
                            </tr>
                          )}
                          {resellerClientEditFor === c.id && (
                            <tr>
                              <td colSpan={5} style={{ background: 'rgba(0,0,0,0.2)', padding: '12px 16px' }}>
                                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                                  <div>
                                    <label style={{ display: 'block', fontSize: 12, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Usuario</label>
                                    <input
                                      className="cs-field"
                                      value={resellerClientEditForm.username}
                                      onChange={(e) => setResellerClientEditForm(f => ({ ...f, username: e.target.value }))}
                                    />
                                  </div>
                                  <div>
                                    <label style={{ display: 'block', fontSize: 12, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Nueva contraseña (opcional)</label>
                                    <input
                                      className="cs-field"
                                      type="text"
                                      value={resellerClientEditForm.password}
                                      onChange={(e) => setResellerClientEditForm(f => ({ ...f, password: e.target.value }))}
                                      placeholder="dejar vacío para no cambiar"
                                    />
                                  </div>
                                  <button className="cs-btn cs-btn-primary cs-btn-red" type="button" onClick={() => submitResellerClientEdit(c.id)} style={{ padding: '10px 20px', fontWeight: 700 }}>
                                    Guardar cambios
                                  </button>
                                  <button className="cs-btn" type="button" onClick={() => setResellerClientEditFor(null)} style={{ padding: '10px 16px' }}>
                                    Cancelar
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
              <div style={{ marginTop: 12, fontSize: 12, color: 'rgba(180,180,180,0.5)' }}>
                El saldo que transfieres a un cliente se descuenta de tu propio balance (recargado vía OxaPay).
              </div>
            </div>
          </section>
        )}

        {/* ── RESELLER CALL LOGS ─────────────────────────────────────────── */}
        {active === 'reseller-calls' && isReseller && !user?.isAdmin && (
          <section style={{ marginTop: 0 }}>
            <div style={{ marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
              <div>
                <div style={{ fontSize: 13, color: 'rgba(180,180,180,0.7)', marginBottom: 4 }}>Reseller Panel</div>
                <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>Call Logs</h2>
              </div>
              <button className="cs-link-btn" type="button" onClick={() => loadCalls()}>Refrescar</button>
            </div>

            <div className="cs-card" style={{ padding: 16 }}>
              {/* Filters */}
              <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
                <input className="cs-field" placeholder="Buscar destino, estado..." value={filter} onChange={(e) => setFilter(e.target.value)} style={{ maxWidth: 300 }} />
                <select className="cs-field" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ width: 160 }}>
                  <option value="all">Todos los estados</option>
                  <option value="answered">Respondidas</option>
                  <option value="busy">Ocupado</option>
                  <option value="no answer">Sin respuesta</option>
                  <option value="failed">Fallidas</option>
                </select>
                <span style={{ fontSize: 12, color: 'rgba(180,180,180,0.5)', marginLeft: 'auto' }}>{filteredCalls.length} registros</span>
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table className="cs-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Fecha / Hora</th>
                      <th>Destino</th>
                      <th>Duración</th>
                      <th>Seg. facturados</th>
                      <th>Cobrado</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCalls.length === 0 ? (
                      <tr><td colSpan="6" className="cs-muted">No hay llamadas que coincidan con el filtro.</td></tr>
                    ) : filteredCalls.slice(0, 200).map((c) => {
                      const dur = c.duration != null ? `${Math.floor(c.duration / 60)}:${String(c.duration % 60).padStart(2, '0')}` : '—';
                      const disp = String(c.disposition || c.status || '').toUpperCase();
                      const isAnswered = disp === 'ANSWERED' || disp === 'ANSWER';
                      const charged = getCdrDisplayCredit(c, cdrDisplayMin, cdrChargeMin, false);
                      const bs = c.billable_seconds != null ? Number(c.billable_seconds) : 0;
                      return (
                        <tr key={c.id}>
                          <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{c.created_at ? new Date(c.created_at).toLocaleString() : '—'}</td>
                          <td style={{ fontWeight: 600 }}>{c.phone || c.caller_id || c.customer || '—'}</td>
                          <td>{dur}</td>
                          <td style={{ fontSize: 12, color: 'rgba(180,180,180,0.7)' }}>{bs > 0 ? `${bs}s` : '—'}</td>
                          <td style={{ fontWeight: 600, color: charged > 0 ? '#fbbf24' : 'rgba(180,180,180,0.5)' }}>
                            {charged > 0 ? `$${charged.toFixed(4)}` : 'Sin cargo'}
                          </td>
                          <td>
                            <span className={`cs-tag ${isAnswered ? 'cs-tag-new' : 'cs-tag-danger'}`} style={{ fontSize: 11 }}>
                              {disp || 'UNKNOWN'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {/* ── OTP CAPTURE ──────────────────────────────────────────────────────── */}
        {active === 'otp-capture' && (() => {
          const statusConfig = {
            idle:         { color: 'rgba(180,180,180,0.5)', label: 'Listo para iniciar',       icon: '📋' },
            calling:      { color: '#fdba74',               label: 'Llamando al cliente...',   icon: '📞' },
            ringing:      { color: '#fdba74',               label: 'Timbrando...',             icon: '🔔' },
            answered:     { color: '#fbbf24',               label: 'Contestó — reproduciendo mensaje...', icon: '🗣️' },
            waiting_code: { color: '#fbbf24',               label: 'Esperando código...',      icon: '⌨️' },
            thinking:     { color: '#60a5fa',               label: 'Verificando código...',    icon: '🤔' },
            retrying:     { color: '#fb923c',               label: 'Código incorrecto — reintentando...', icon: '🔁' },
            hangup:       { color: '#b4b4b4',               label: 'Cliente colgó',            icon: '📵' },
            verified:     { color: '#4ade80',               label: 'Verificado ✅',            icon: '✅' },
            failed:       { color: '#f87171',               label: 'Fallido ❌',               icon: '❌' },
            expired:      { color: '#f87171',               label: 'Expirado ⏱',              icon: '⏱' },
            cancelled:    { color: '#b4b4b4',               label: 'Cancelado',                icon: '🚫' },
            error:        { color: '#f87171',               label: 'Error',                    icon: '⚠️' },
          };
          const sc = statusConfig[otpStatus] || statusConfig.idle;
          const isActive = ['calling', 'ringing', 'answered', 'waiting_code', 'thinking', 'retrying'].includes(otpStatus);
          const isDone   = ['verified', 'failed', 'expired', 'cancelled', 'error', 'hangup'].includes(otpStatus);

          const steps = [
            { key: 'idle',         label: 'Listo',              short: '1' },
            { key: 'calling',      label: 'Llamando',           short: '2' },
            { key: 'waiting_code', label: 'Cliente marca código', short: '3' },
            { key: 'verified',     label: 'Resultado',          short: '4' },
          ];
          // Agrupa estados "en vivo" bajo el paso visual al que pertenecen
          const stepGroupOf = (s) => {
            if (['calling', 'ringing'].includes(s)) return 'calling';
            if (['answered', 'waiting_code', 'thinking', 'retrying'].includes(s)) return 'waiting_code';
            if (['verified', 'failed', 'expired', 'cancelled', 'error', 'hangup'].includes(s)) return 'verified';
            return s;
          };
          const currentStepIdx = steps.findIndex(st => st.key === stepGroupOf(otpStatus));

          return (
            <section style={{ marginTop: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 300px', gap: 16, alignItems: 'start' }}>

                {/* ── Panel principal ── */}
                <div className="cs-card" style={{ padding: 24 }}>

                  {/* Header */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
                    <div>
                      <h3 style={{ margin: 0, fontSize: 18 }}>🔐 OTP Capture</h3>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px', borderRadius: 20, background: 'rgba(255,255,255,0.04)', border: `1px solid ${sc.color}` }}>
                      <span style={{ fontSize: 15 }}>{sc.icon}</span>
                      <span style={{ fontSize: 13, fontWeight: 600, color: sc.color }}>{sc.label}</span>
                      {isActive && <span style={{ width: 7, height: 7, borderRadius: '50%', background: sc.color, animation: 'pulse 1.5s infinite', display: 'inline-block' }} />}
                    </div>
                  </div>

                  {/* Stepper */}
                  <div style={{ display: 'flex', alignItems: 'center', marginBottom: 24 }}>
                    {steps.map((step, i) => {
                      const stepIdx = i;
                      const isCompleted = currentStepIdx > stepIdx && otpStatus !== 'idle';
                      const isCurrent   = step.key === stepGroupOf(otpStatus) || (step.key === 'verified' && isDone);
                      const isResultFail = isCurrent && step.key === 'verified' && (otpStatus === 'failed' || otpStatus === 'expired' || otpStatus === 'cancelled' || otpStatus === 'error' || otpStatus === 'hangup');
                      const dotBg = isCompleted ? '#4ade80' : isCurrent ? (isResultFail ? '#f87171' : sc.color) : 'rgba(255,255,255,0.08)';
                      const lineBg = isCompleted ? '#4ade80' : 'rgba(255,255,255,0.08)';
                      return (
                        <div key={step.key} style={{ display: 'contents' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5, minWidth: 0 }}>
                            <div style={{ width: 28, height: 28, borderRadius: '50%', background: dotBg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: (isCompleted || isCurrent) ? '#141414' : 'rgba(180,180,180,0.5)', transition: 'background 0.3s', flexShrink: 0 }}>
                              {isCompleted ? '✓' : step.short}
                            </div>
                            <div style={{ fontSize: 10, color: (isCompleted || isCurrent) ? 'rgba(229,231,235,0.8)' : 'rgba(180,180,180,0.4)', textAlign: 'center', lineHeight: 1.3, maxWidth: 72 }}>{step.label}</div>
                          </div>
                          {i < steps.length - 1 && (
                            <div style={{ flex: 1, height: 2, background: lineBg, margin: '0 6px', marginBottom: 18, transition: 'background 0.3s' }} />
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* ─── Formulario de contacto ─── */}
                  <div style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 10, padding: '16px 18px', marginBottom: 16 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: 'rgba(180,180,180,0.5)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
                      📇 Datos del contacto a verificar
                    </div>

                    {/* Número de salida */}
                    <div style={{ marginBottom: 10 }}>
                      <label style={{ fontSize: 12, color: 'rgba(229,231,235,0.7)', display: 'block', marginBottom: 5 }}>
                        📤 Número de salida <span style={{ color: 'rgba(180,180,180,0.4)', fontWeight: 400 }}>(el que verá el cliente en su pantalla)</span>
                      </label>
                      <input
                        className="cs-field"
                        style={{ width: '100%', fontSize: 14, fontFamily: 'monospace' }}
                        placeholder="+50212345678"
                        value={otpContactName}
                        onChange={(e) => setOtpContactName(e.target.value)}
                        disabled={isActive}
                      />
                    </div>

                    {/* Teléfono destinatario */}
                    <div>
                      <label style={{ fontSize: 12, color: 'rgba(229,231,235,0.7)', display: 'block', marginBottom: 5 }}>
                        📲 Número que <strong>recibirá</strong> la llamada OTP
                        <span style={{ fontWeight: 400, color: 'rgba(180,180,180,0.45)', marginLeft: 6 }}>(formato E.164)</span>
                      </label>
                      <div style={{ display: 'flex', gap: 10 }}>
                        <input
                          className="cs-field"
                          style={{ flex: 1, fontSize: 16, fontFamily: 'monospace', fontWeight: 600 }}
                          placeholder="+50212345678"
                          value={otpPhone}
                          onChange={(e) => setOtpPhone(e.target.value)}
                          disabled={isActive}
                          onKeyDown={(e) => { if (e.key === 'Enter' && !isActive && !isDone) otpSend(); }}
                        />
                        {!isActive && !isDone && (
                          <button className="cs-btn cs-btn-primary" onClick={otpSend} style={{ padding: '0 22px', fontSize: 14, whiteSpace: 'nowrap' }}>
                            📞 Llamar y verificar
                          </button>
                        )}
                        {isActive && (
                          <button className="cs-btn" onClick={otpCancel} style={{ padding: '0 18px', background: 'rgba(248,113,113,0.12)', color: '#f87171', border: '1px solid rgba(248,113,113,0.3)', whiteSpace: 'nowrap' }}>
                            🚫 Cancelar
                          </button>
                        )}
                        {isDone && (
                          <button className="cs-btn" onClick={otpReset} style={{ padding: '0 18px', whiteSpace: 'nowrap' }}>
                            🔄 Nueva verificación
                          </button>
                        )}
                      </div>
                      <div style={{ marginTop: 6, fontSize: 11, color: 'rgba(180,180,180,0.38)' }}>
                        Ej: +50212345678 (Guatemala) · +18005551234 (EEUU) · +521XXXXXXXXXX (México)
                      </div>
                    </div>
                  </div>

                  {/* Mensaje de estado */}
                  {otpMsg && (
                    <div style={{ marginBottom: 14, fontSize: 13, color: otpStatus === 'verified' ? '#4ade80' : (otpStatus === 'failed' || otpStatus === 'expired' || otpStatus === 'error') ? '#f87171' : '#fbbf24', padding: '10px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.04)', border: `1px solid ${otpStatus === 'verified' ? 'rgba(74,222,128,0.2)' : (otpStatus === 'failed' || otpStatus === 'expired' || otpStatus === 'error') ? 'rgba(248,113,113,0.2)' : 'rgba(251,191,36,0.2)'}` }}>
                      {otpMsg}
                    </div>
                  )}

                  {/* ─── Marcando en vivo (lo que el cliente va presionando) ─── */}
                  {otpCode && (
                    <div style={{ margin: '0 0 14px', padding: '18px 22px', background: otpStatus === 'verified' ? 'rgba(74,222,128,0.07)' : 'rgba(251,191,36,0.07)', border: `1px solid ${otpStatus === 'verified' ? 'rgba(74,222,128,0.3)' : 'rgba(251,191,36,0.3)'}`, borderRadius: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 11, color: 'rgba(180,180,180,0.55)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>
                            ⌨️ Marcando en vivo
                          </div>
                          <div style={{ marginTop: 2, display: 'flex', gap: 6 }}>
                            {Array.from({ length: 6 }).map((_, i) => {
                              const digit = otpPartialDigits[i];
                              const filled = i < otpPartialDigits.length;
                              return (
                                <div key={i} style={{
                                  width: 40, height: 50, borderRadius: 8,
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  fontFamily: 'monospace', fontSize: 26, fontWeight: 800,
                                  background: filled ? 'rgba(96,165,250,0.15)' : 'rgba(255,255,255,0.04)',
                                  border: `1px solid ${filled ? 'rgba(96,165,250,0.5)' : 'rgba(255,255,255,0.08)'}`,
                                  color: filled ? (otpStatus === 'thinking' ? '#60a5fa' : '#fbbf24') : 'rgba(180,180,180,0.3)',
                                  transition: 'all 0.15s ease',
                                }}>
                                  {filled ? digit : '•'}
                                </div>
                              );
                            })}
                          </div>
                          <div style={{ fontSize: 12, color: 'rgba(180,180,180,0.5)', marginTop: 10 }}>
                            {otpStatus === 'verified'
                              ? '✅ El cliente ingresó el código correctamente'
                              : otpStatus === 'thinking'
                              ? '🤔 Verificando el código ingresado...'
                              : otpStatus === 'retrying'
                              ? '🔁 Fue incorrecto, pidiéndole que vuelva a marcar...'
                              : otpStatus === 'waiting_code'
                              ? '📞 Dile el código al cliente — él lo marcará en su teléfono'
                              : otpStatus === 'answered'
                              ? '🗣️ Contestó — escuchando el mensaje de bienvenida...'
                              : otpStatus === 'ringing'
                              ? '🔔 Timbrando, esperando que conteste...'
                              : otpStatus === 'calling'
                              ? '⏳ Esperando que el cliente conteste...'
                              : 'Código de esta sesión'}
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8, marginLeft: 16 }}>
                          {otpCountdown !== null && otpCountdown > 0 && (
                            <div style={{ fontSize: 11, color: otpCountdown < 60 ? '#f87171' : 'rgba(180,180,180,0.5)', textAlign: 'right' }}>
                              ⏱ Expira en<br />
                              <span style={{ fontSize: 20, fontWeight: 700, fontFamily: 'monospace', color: otpCountdown < 60 ? '#f87171' : '#fbbf24' }}>
                                {Math.floor(otpCountdown / 60)}:{String(otpCountdown % 60).padStart(2, '0')}
                              </span>
                            </div>
                          )}
                          {/* Botones de override manual */}
                          {!['verified','failed','expired','cancelled','error','hangup','idle'].includes(otpStatus) && (
                            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                              <button
                                title="Marcar como verificado"
                                onClick={async () => {
                                  const token = localStorage.getItem('cs_token');
                                  await fetch(`${API}/otp/override`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                                    body: JSON.stringify({ phone: otpPhone, result: 'verified' }),
                                  });
                                }}
                                style={{
                                  width: 36, height: 36, borderRadius: 8, border: '1px solid rgba(74,222,128,0.5)',
                                  background: 'rgba(74,222,128,0.12)', color: '#4ade80',
                                  fontSize: 18, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  transition: 'all 0.15s',
                                }}
                                onMouseEnter={e => { e.currentTarget.style.background = 'rgba(74,222,128,0.25)'; }}
                                onMouseLeave={e => { e.currentTarget.style.background = 'rgba(74,222,128,0.12)'; }}
                              >✓</button>
                              <button
                                title="Marcar como incorrecto / reintentar"
                                onClick={async () => {
                                  const token = localStorage.getItem('cs_token');
                                  await fetch(`${API}/otp/override`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                                    body: JSON.stringify({ phone: otpPhone, result: 'failed' }),
                                  });
                                }}
                                style={{
                                  width: 36, height: 36, borderRadius: 8, border: '1px solid rgba(248,113,113,0.5)',
                                  background: 'rgba(248,113,113,0.12)', color: '#f87171',
                                  fontSize: 18, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  transition: 'all 0.15s',
                                }}
                                onMouseEnter={e => { e.currentTarget.style.background = 'rgba(248,113,113,0.25)'; }}
                                onMouseLeave={e => { e.currentTarget.style.background = 'rgba(248,113,113,0.12)'; }}
                              >✕</button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Call ID (sutil) */}
                  {otpCallId && (
                    <div style={{ fontSize: 11, color: 'rgba(180,180,180,0.35)', padding: '6px 10px', background: 'rgba(255,255,255,0.02)', borderRadius: 6 }}>
                      Call ID: <span style={{ fontFamily: 'monospace' }}>{otpCallId}</span>
                    </div>
                  )}
                </div>

                {/* ── Log de actividad ── */}
                <div className="cs-card" style={{ padding: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>📋 Actividad</div>
                    <button className="cs-link-btn" style={{ fontSize: 11 }} onClick={() => setOtpHistory([])}>Limpiar</button>
                  </div>

                  {/* Resumen sesión activa */}
                  {(isActive || isDone) && otpPhone && (
                    <div style={{ marginBottom: 10, padding: '10px 12px', background: 'rgba(255,255,255,0.04)', borderRadius: 8, fontSize: 12 }}>
                      {otpContactName && <div style={{ fontWeight: 600, color: '#f5f5f4', marginBottom: 2 }}>{otpContactName}</div>}
                      <div style={{ fontFamily: 'monospace', color: '#fdba74' }}>{otpPhone}</div>
                      <div style={{ marginTop: 4, color: sc.color, fontWeight: 500 }}>{sc.icon} {sc.label}</div>
                    </div>
                  )}

                  {otpHistory.length === 0 ? (
                    <div style={{ color: 'rgba(180,180,180,0.35)', fontSize: 12, textAlign: 'center', padding: '20px 0' }}>Sin actividad aún</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 360, overflowY: 'auto' }}>
                      {[...otpHistory].reverse().map((h, i) => (
                        <div key={i} style={{ fontSize: 11, padding: '6px 10px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', borderLeft: `3px solid ${h.type === 'success' ? '#4ade80' : h.type === 'error' ? '#f87171' : h.type === 'warn' ? '#fbbf24' : '#fdba74'}` }}>
                          <div style={{ color: 'rgba(180,180,180,0.4)', marginBottom: 2 }}>{h.ts}</div>
                          <div style={{ color: h.type === 'success' ? '#4ade80' : h.type === 'error' ? '#f87171' : h.type === 'warn' ? '#fbbf24' : '#f5f5f4', lineHeight: 1.4 }}>{h.msg}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {isActive && (
                    <div style={{ marginTop: 10, fontSize: 11, color: 'rgba(180,180,180,0.45)', display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#fbbf24', display: 'inline-block', animation: 'pulse 1.5s infinite', flexShrink: 0 }} />
                      Actualizando cada 3s...
                    </div>
                  )}
                </div>

                {/* ── Mensaje de voz (solo admin) ── */}
                {user?.isAdmin && (
                  <div className="cs-card" style={{ padding: 16 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>🗣️ Mensaje de voz de la llamada</div>
                    <div style={{ fontSize: 11, color: 'rgba(180,180,180,0.5)', marginBottom: 10, lineHeight: 1.4 }}>
                      Lo que escucha el cliente al contestar, antes de marcar el código. No uses comas ni saltos de línea.
                    </div>
                    <textarea
                      className="cs-field"
                      style={{ width: '100%', minHeight: 72, fontSize: 13, fontFamily: 'inherit', resize: 'vertical' }}
                      maxLength={300}
                      value={otpVoiceMsgDraft}
                      onChange={(e) => setOtpVoiceMsgDraft(e.target.value.replace(/[\r\n,]/g, ' '))}
                      placeholder="Please enter your verification code followed by the pound key"
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                      <span style={{ fontSize: 10, color: 'rgba(180,180,180,0.35)' }}>{otpVoiceMsgDraft.length}/300</span>
                      <button
                        className="cs-btn cs-btn-primary"
                        style={{ fontSize: 12, padding: '6px 14px' }}
                        disabled={otpVoiceMsgSaving || otpVoiceMsgDraft.trim() === otpVoiceMsg.trim()}
                        onClick={otpVoiceMsgSave}
                      >
                        {otpVoiceMsgSaving ? 'Guardando...' : '💾 Guardar'}
                      </button>
                    </div>
                    {otpVoiceMsgNotice && (
                      <div style={{ marginTop: 8, fontSize: 12 }}>{otpVoiceMsgNotice}</div>
                    )}
                  </div>
                )}

              </div>
            </section>
          );
        })()}

        {/* ── RESELLERS ADMIN ───────────────────────────────────────────────── */}
        {active === 'admin-resellers' && user?.isAdmin && (
          <section className="cs-card" style={{ marginTop: 16 }}>
            <div className="cs-section-head">
              <h3>Resellers</h3>
              <button className="cs-link-btn" type="button" onClick={loadResellers}>Refrescar</button>
            </div>

            {/* Asignar tarifa reseller */}
            <div className="cs-card" style={{ marginBottom: 18, padding: 14 }}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>Asignar tarifa reseller a usuario</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Usuario</label>
                  <select
                    className="cs-field"
                    style={{ minWidth: 220 }}
                    value={resellerForm.user_id}
                    onChange={(e) => setResellerForm(f => ({ ...f, user_id: e.target.value }))}
                  >
                    <option value="">— Selecciona un usuario —</option>
                    {adminCustomers
                      .filter(c => !resellers.find(r => r.id === c.id))
                      .map(c => (
                        <option key={c.id} value={c.id}>
                          {c.username}  (ID: {c.id}) — ${Number(c.balance_usd || 0).toFixed(2)}
                        </option>
                      ))
                    }
                    {resellers.length > 0 && (
                      <optgroup label="── Ya son resellers ──">
                        {resellers.map(r => (
                          <option key={r.id} value={r.id}>
                            {r.username} (ID: {r.id}) — tarifa actual ${Number(r.reseller_rate_usd_per_min).toFixed(4)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Tarifa $/min</label>
                  <input className="cs-field" style={{ width: 120 }} placeholder="0.35" type="number" step="0.01"
                    value={resellerForm.rate_usd_per_min}
                    onChange={(e) => setResellerForm(f => ({ ...f, rate_usd_per_min: e.target.value }))} />
                </div>
                <button className="cs-btn" onClick={saveReseller}>Guardar reseller</button>
              </div>
              {resellerMsg && <div style={{ marginTop: 8, fontSize: 13 }}>{resellerMsg}</div>}
              <div style={{ marginTop: 8, fontSize: 11, color: 'rgba(229,231,235,0.5)' }}>
                Recarga: de ${RESELLER_MIN_RECHARGE} a ${RESELLER_MAX_RECHARGE} USD · Cobro por segundo exacto, desde que el destino contesta
              </div>
              {resellerBgMsg && <div style={{ marginTop: 8, fontSize: 13 }}>{resellerBgMsg}</div>}
              <div style={{ marginTop: 4, fontSize: 11, color: 'rgba(229,231,235,0.5)' }}>
                "Fondo del panel" (en la tabla de abajo): imagen de fondo que verá el reseller y todos los clientes que él cree. Deja vacío para quitarla.
              </div>
            </div>

            {/* Lista de resellers con rentabilidad */}
            {resellers.length === 0
              ? <div style={{ color: 'rgba(229,231,235,0.5)', padding: 10 }}>No hay resellers configurados aún.</div>
              : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="cs-table" style={{ width: '100%' }}>
                    <thead>
                      <tr>
                        <th>Usuario</th>
                        <th>Tarifa $/min</th>
                        <th>Saldo</th>
                        <th>Total recargado</th>
                        <th style={{ color: '#fbbf24' }}>Facturado total</th>
                        <th style={{ color: '#f87171' }}>Costo (Mystic)</th>
                        <th style={{ color: '#4ade80' }}>Ganancia total</th>
                        <th style={{ color: '#fdba74' }}>Este mes 💰</th>
                        <th>Llamadas</th>
                        <th>Estado</th>
                        <th>Fondo del panel</th>
                        <th>Acciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resellers.map(r => (
                        <Fragment key={r.id}>
                        <tr>
                          <td>
                            <strong>{r.username}</strong>
                            <br/><span style={{ fontSize: 11, color: 'rgba(229,231,235,0.5)' }}>ID: {r.id}</span>
                          </td>
                          <td style={{ fontWeight: 700, color: '#fbbf24' }}>${Number(r.reseller_rate_usd_per_min).toFixed(4)}</td>
                          <td>${Number(r.balance_usd || 0).toFixed(2)}</td>
                          <td>${Number(r.total_reloaded_usd || 0).toFixed(2)}</td>
                          <td style={{ color: '#fbbf24', fontWeight: 600 }}>${Number(r.total_charged_usd || 0).toFixed(2)}</td>
                          <td style={{ color: '#f87171' }}>${Number(r.estimated_cost_usd || 0).toFixed(2)}</td>
                          <td style={{ color: '#4ade80', fontWeight: 700 }}>${Number(r.profit_usd || 0).toFixed(2)}</td>
                          <td style={{ color: '#fdba74', fontWeight: 600 }}>
                            ${Number(r.monthly_profit_usd || 0).toFixed(2)}
                            <br/><span style={{ fontSize: 10, color: 'rgba(180,180,180,0.5)' }}>de ${Number(r.monthly_charged_usd || 0).toFixed(2)}</span>
                          </td>
                          <td>{r.total_calls}</td>
                          <td><span style={{ color: r.status === 'active' ? '#4ade80' : '#f87171' }}>{r.status}</span></td>
                          <td>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input
                                className="cs-field"
                                style={{ width: 160, fontSize: 11 }}
                                placeholder="URL de imagen"
                                value={resellerBgInputs[r.id] ?? (r.reseller_background_url || '')}
                                onChange={(e) => setResellerBgInputs(m => ({ ...m, [r.id]: e.target.value }))}
                              />
                              <button className="cs-link-btn" onClick={() => saveResellerBackground(r.id)}>Guardar</button>
                            </div>
                          </td>
                          <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button className="cs-link-btn" onClick={() => loadResellerCdr(r.id, r.username)}>CDR</button>
                            <button className="cs-link-btn" style={{ color: r.reseller_trunk_host ? '#4ade80' : undefined }} onClick={() => openResellerTrunkPanel(r)}>
                              Trunk{r.reseller_trunk_host ? ' ✓' : ''}
                            </button>
                            <button className="cs-link-btn" onClick={() => openResellerPasswordPanel(r.id)}>Contraseña</button>
                            <button className="cs-link-btn" style={{ color: '#f87171' }} onClick={() => removeReseller(r.id, r.username)}>Quitar</button>
                          </td>
                        </tr>
                        {resellerPasswordPanelFor === r.id && (
                          <tr>
                            <td colSpan={12} style={{ background: 'rgba(255,255,255,0.03)', padding: 14 }}>
                              <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 13 }}>
                                Cambiar contraseña de acceso de {r.username}
                              </div>
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Nueva contraseña</label>
                                  <input
                                    className="cs-field"
                                    style={{ width: 200 }}
                                    type="text"
                                    value={resellerPasswordValue}
                                    onChange={(e) => setResellerPasswordValue(e.target.value)}
                                    placeholder="mínimo 6 caracteres"
                                  />
                                </div>
                                <button className="cs-btn cs-btn-primary cs-btn-red" onClick={() => saveResellerPassword(r.id, r.username)}>Guardar contraseña</button>
                                <button className="cs-btn" onClick={() => setResellerPasswordPanelFor(null)}>Cancelar</button>
                              </div>
                              {resellerPasswordMsg && <div style={{ marginTop: 8, fontSize: 13 }}>{resellerPasswordMsg}</div>}
                              <div style={{ marginTop: 6, fontSize: 11, color: 'rgba(180,180,180,0.5)' }}>
                                Se aplica de inmediato. Avísale a {r.username} su nueva contraseña por un canal seguro.
                              </div>
                            </td>
                          </tr>
                        )}
                        {resellerTrunkPanelFor === r.id && (
                          <tr>
                            <td colSpan={12} style={{ background: 'rgba(255,255,255,0.03)', padding: 14 }}>
                              <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 13 }}>
                                Trunk SIP de salida propio para {r.username} {r.reseller_trunk_host ? <span style={{ color: '#4ade80', fontWeight: 400 }}>(activo: {r.reseller_trunk_host})</span> : <span style={{ color: 'rgba(180,180,180,0.6)', fontWeight: 400 }}>(usa el trunk global actualmente)</span>}
                              </div>
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Host / IP *</label>
                                  <input className="cs-field" style={{ width: 160 }} value={resellerTrunkForm.host} onChange={(e) => setResellerTrunkForm(f => ({ ...f, host: e.target.value }))} placeholder="162.33.179.45" />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Puerto</label>
                                  <input className="cs-field" style={{ width: 80 }} value={resellerTrunkForm.port} onChange={(e) => setResellerTrunkForm(f => ({ ...f, port: e.target.value }))} placeholder="5060" />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Usuario SIP *</label>
                                  <input className="cs-field" style={{ width: 140 }} value={resellerTrunkForm.username} onChange={(e) => setResellerTrunkForm(f => ({ ...f, username: e.target.value }))} placeholder="ShippedX" />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Contraseña</label>
                                  <input className="cs-field" style={{ width: 160 }} type="text" value={resellerTrunkForm.password} onChange={(e) => setResellerTrunkForm(f => ({ ...f, password: e.target.value }))} placeholder={r.reseller_trunk_has_password ? 'Vacío = no cambia' : ''} />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>From User</label>
                                  <input className="cs-field" style={{ width: 120 }} value={resellerTrunkForm.fromuser} onChange={(e) => setResellerTrunkForm(f => ({ ...f, fromuser: e.target.value }))} placeholder="= usuario" />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <label style={{ fontSize: 11, color: 'rgba(229,231,235,0.6)' }}>Nombre</label>
                                  <input className="cs-field" style={{ width: 120 }} value={resellerTrunkForm.name} onChange={(e) => setResellerTrunkForm(f => ({ ...f, name: e.target.value }))} placeholder="Zone" />
                                </div>
                                <button className="cs-btn" onClick={() => saveResellerTrunk(r.id)}>Guardar trunk</button>
                                {r.reseller_trunk_host && (
                                  <button className="cs-link-btn" style={{ color: '#f87171' }} onClick={() => clearResellerTrunk(r.id)}>Quitar trunk (volver al global)</button>
                                )}
                              </div>
                              {resellerTrunkMsg && <div style={{ marginTop: 8, fontSize: 13 }}>{resellerTrunkMsg}</div>}
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                  {/* Totales */}
                  {resellers.length > 1 && (
                    <div style={{ marginTop: 12, padding: '10px 16px', background: 'rgba(255,255,255,0.04)', borderRadius: 8, display: 'flex', gap: 24, flexWrap: 'wrap', fontSize: 13 }}>
                      <span>Resellers activos: <strong>{resellers.filter(r => r.status === 'active').length}</strong></span>
                      <span style={{ color: '#fbbf24' }}>Total facturado: <strong>${resellers.reduce((s, r) => s + Number(r.total_charged_usd || 0), 0).toFixed(2)}</strong></span>
                      <span style={{ color: '#4ade80' }}>Ganancia total: <strong>${resellers.reduce((s, r) => s + Number(r.profit_usd || 0), 0).toFixed(2)}</strong></span>
                      <span style={{ color: '#fdba74' }}>Ganancia este mes: <strong>${resellers.reduce((s, r) => s + Number(r.monthly_profit_usd || 0), 0).toFixed(2)}</strong></span>
                    </div>
                  )}
                </div>
              )
            }

            {/* CDR del reseller seleccionado */}
            {resellerCdr.userId && (
              <div style={{ marginTop: 24 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <strong>CDR — {resellerCdr.username} ({resellerCdr.total} llamadas)</strong>
                  <button className="cs-link-btn" onClick={() => setResellerCdr({ userId: null, username: '', calls: [], total: 0 })}>Cerrar</button>
                </div>
                <table className="cs-table" style={{ width: '100%' }}>
                  <thead>
                    <tr><th>Fecha</th><th>Destino</th><th>Duración</th><th>Cobrado</th><th>Estado</th></tr>
                  </thead>
                  <tbody>
                    {resellerCdr.calls.map(c => (
                      <tr key={c.id}>
                        <td style={{ fontSize: 12 }}>{new Date(c.created_at).toLocaleString()}</td>
                        <td>{c.phone || c.customer}</td>
                        <td>{c.duration}s</td>
                        <td>${Number(c.credit_used || 0).toFixed(4)}</td>
                        <td>{c.disposition || c.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
        {/* ── PDF EDITOR ───────────────────────────────────────────────────── */}
        {active === 'pdf-editor' && (
          <section className="cs-card" style={{ marginTop: 16, padding: 0, overflow: 'hidden' }}>
            <div className="cs-section-head" style={{ padding: '14px 16px', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
              <h3>ST4MENT B4NK</h3>
              <span className="cs-stage-pill">Preview gratis · $25 para editar</span>
            </div>
            {/* Banner: subir PDF y ganar bonus */}
            {!user?.isAdmin && (
              <div style={{
                margin: '14px 16px 0',
                padding: '18px 20px',
                borderRadius: 12,
                background: 'linear-gradient(105deg, rgba(249,115,22,0.22) 0%, rgba(234,179,8,0.14) 100%)',
                border: '2px solid rgba(249,115,22,0.65)',
                boxShadow: '0 0 22px rgba(249,115,22,0.18), inset 0 0 0 1px rgba(255,255,255,0.04)',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 14,
              }}>
                <span style={{ fontSize: 30, lineHeight: 1, flexShrink: 0, marginTop: 2, filter: 'drop-shadow(0 0 6px rgba(249,115,22,0.7))' }}>📢</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{
                    fontSize: 14.5,
                    fontWeight: 800,
                    color: '#fb923c',
                    marginBottom: 7,
                    letterSpacing: 0.4,
                    textShadow: '0 0 12px rgba(249,115,22,0.5)',
                    textTransform: 'uppercase',
                  }}>
                    📋 NOVADIALER — AVISO IMPORTANTE
                  </div>
                  <div style={{ fontSize: 13, color: 'rgba(229,231,235,0.95)', lineHeight: 1.65, marginBottom: 8 }}>
                    ¿Tu banco no está en el sistema? ¡Ayúdanos a completar la base!<br/>
                    Si tienes un PDF bancario que no está disponible, <strong style={{ color: '#fff' }}>súbelo desde la barra de arriba</strong> haciendo clic en <span style={{ color: '#facc15', fontWeight: 800, background: 'rgba(250,204,21,0.12)', padding: '1px 6px', borderRadius: 5 }}>«+ Subir y ganar bono»</span> y te recompensamos con un <span style={{ color: '#facc15', fontWeight: 800 }}>BONUS 💰</span> en tu cuenta.
                  </div>
                  <div style={{
                    fontSize: 12,
                    color: 'rgba(229,231,235,0.65)',
                    borderTop: '1px solid rgba(249,115,22,0.2)',
                    paddingTop: 8,
                    lineHeight: 1.5,
                  }}>
                    ⏱ Los bonos se acreditan <strong style={{ color: 'rgba(229,231,235,0.85)' }}>en las próximas 24 horas</strong> una vez aprobado el PDF. Cualquier duda escríbenos. ✅
                  </div>
                </div>
              </div>
            )}
            <PdfEditor token={token} />
          </section>
        )}

      </main>
      </div>
    </div>
  );
}