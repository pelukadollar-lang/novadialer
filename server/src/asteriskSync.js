/**
 * Sincroniza sip_devices + trunk de salida → agente Asterisk (VPS).
 * - /sync       → sip_novadialer.conf (extensiones de usuarios)
 * - /sync-trunk → sip_novadialer_trunk.conf + sip_novadialer_register.conf (proveedor SIP)
 */
const db = require('./db');
const { getGlobalOutboundTrunk, getTrunkConfig } = require('./appSettings');

const ASTERISK_SYNC_URL    = (process.env.ASTERISK_SYNC_URL || '').trim();
const ASTERISK_SYNC_SECRET = (process.env.ASTERISK_SYNC_SECRET || process.env.ASTERISK_SYNC_TOKEN || '').trim();

/** Construye la URL de trunk-sync a partir de ASTERISK_SYNC_URL (cambia /sync por /sync-trunk) */
function getTrunkSyncUrl() {
  if (!ASTERISK_SYNC_URL) return '';
  return ASTERISK_SYNC_URL.replace(/\/sync$/, '/sync-trunk');
}

/**
 * Sincroniza dispositivos SIP de usuarios al VPS.
 * @returns {Promise<{ ok: boolean, skipped?: boolean, reason?: string, httpStatus?: number, detail?: string }>}
 */
async function syncToAsterisk() {
  if (!ASTERISK_SYNC_URL) {
    console.log('[NovaDialer] ASTERISK_SYNC_URL no configurada; no se envía sync a Asterisk');
    return { ok: false, skipped: true, reason: 'ASTERISK_SYNC_URL no configurada en el servidor (Railway).' };
  }
  if (!ASTERISK_SYNC_SECRET) {
    console.log('[NovaDialer] ASTERISK_SYNC_SECRET no configurada; no se envía sync a Asterisk');
    return { ok: false, skipped: true, reason: 'ASTERISK_SYNC_SECRET no configurada en el servidor.' };
  }
  try {
    const r = await db.pool.query(
      `SELECT sd.sip_username, sd.caller_name, sd.caller_number, sd.sip_password,
              u.id AS user_id, u.sip_allowed_ip,
              u.reseller_trunk_host AS own_trunk_host, u.reseller_trunk_port AS own_trunk_port,
              u.reseller_trunk_username AS own_trunk_username, u.reseller_trunk_password AS own_trunk_password,
              u.reseller_trunk_fromuser AS own_trunk_fromuser, u.reseller_trunk_name AS own_trunk_name,
              pu.id AS parent_id,
              pu.reseller_trunk_host AS parent_trunk_host, pu.reseller_trunk_port AS parent_trunk_port,
              pu.reseller_trunk_username AS parent_trunk_username, pu.reseller_trunk_password AS parent_trunk_password,
              pu.reseller_trunk_fromuser AS parent_trunk_fromuser, pu.reseller_trunk_name AS parent_trunk_name
       FROM sip_devices sd
       JOIN users u ON u.id = sd.user_id
       LEFT JOIN users pu ON pu.id = u.parent_reseller_id
       WHERE sd.status = 1
       ORDER BY sd.sip_username`
    );
    const globalTrunk = await getGlobalOutboundTrunk();
    if (globalTrunk !== 'auto') {
      console.log('[NovaDialer] Asterisk sync: tronco global activo =', globalTrunk);
    }

    // Trunks custom en uso (por reseller), para que el agente Asterisk los escriba además del trunk global.
    const trunksBySlug = {};
    const devices = (r.rows || []).map((d) => {
      let outbound_trunk = 'novadialer-trunk'; // default: trunk global (mystic)
      let ownerId = null;
      let cfg = null;
      if (d.own_trunk_host) {
        ownerId = d.user_id;
        cfg = { host: d.own_trunk_host, port: d.own_trunk_port, username: d.own_trunk_username, password: d.own_trunk_password, fromuser: d.own_trunk_fromuser, name: d.own_trunk_name };
      } else if (d.parent_trunk_host) {
        ownerId = d.parent_id;
        cfg = { host: d.parent_trunk_host, port: d.parent_trunk_port, username: d.parent_trunk_username, password: d.parent_trunk_password, fromuser: d.parent_trunk_fromuser, name: d.parent_trunk_name };
      }
      if (ownerId != null && cfg) {
        const slug = `reseller-${ownerId}`;
        outbound_trunk = slug;
        if (!trunksBySlug[slug]) {
          trunksBySlug[slug] = {
            slug,
            host: cfg.host,
            port: cfg.port || '5060',
            username: cfg.username,
            password: cfg.password || '',
            fromuser: cfg.fromuser || cfg.username,
            name: cfg.name || cfg.host,
          };
        }
      }
      return {
        sip_username: d.sip_username,
        caller_name:  d.caller_name  || '',
        caller_number: d.caller_number || '',
        sip_password: d.sip_password || '',
        allowed_ip: d.sip_allowed_ip || '',
        outbound_trunk,
      };
    });
    const trunks = Object.values(trunksBySlug);
    console.log('[NovaDialer] Enviando sync a Asterisk:', devices.length, 'dispositivos,', trunks.length, 'trunk(s) custom');
    const res = await fetch(ASTERISK_SYNC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: ASTERISK_SYNC_SECRET, devices, trunks }),
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      console.error('[NovaDialer] Asterisk sync respuesta:', res.status, text);
      return { ok: false, skipped: false, httpStatus: res.status, detail: text.slice(0, 500) };
    }
    return { ok: true, skipped: false };
  } catch (err) {
    console.error('[NovaDialer] Asterisk sync error:', err.message);
    return { ok: false, skipped: false, detail: err.message };
  }
}

/**
 * Sincroniza la configuración del trunk SIP de salida al VPS.
 * El agente del VPS escribe sip_novadialer_trunk.conf y recarga Asterisk.
 * @returns {Promise<{ ok: boolean, skipped?: boolean, detail?: string }>}
 */
async function syncTrunkToAsterisk(trunkConfig) {
  const trunkUrl = getTrunkSyncUrl();
  if (!trunkUrl) {
    return { ok: false, skipped: true, reason: 'ASTERISK_SYNC_URL no configurada.' };
  }
  if (!ASTERISK_SYNC_SECRET) {
    return { ok: false, skipped: true, reason: 'ASTERISK_SYNC_SECRET no configurada.' };
  }
  try {
    const config = trunkConfig || await getTrunkConfig();
    if (!config.host || !config.username) {
      return { ok: false, skipped: true, reason: 'Todavía no hay proveedor SIP configurado (host y usuario).' };
    }
    console.log('[NovaDialer] Sincronizando trunk al VPS:', config.host, config.username);
    const res = await fetch(trunkUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: ASTERISK_SYNC_SECRET, trunk: config }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      console.error('[NovaDialer] Trunk sync respuesta:', res.status, text);
      return { ok: false, skipped: false, httpStatus: res.status, detail: text.slice(0, 500) };
    }
    console.log('[NovaDialer] Trunk sync OK:', config.name || config.host);
    return { ok: true, skipped: false };
  } catch (err) {
    console.error('[NovaDialer] Trunk sync error:', err.message);
    return { ok: false, skipped: false, detail: err.message };
  }
}

module.exports = { syncToAsterisk, syncTrunkToAsterisk };
