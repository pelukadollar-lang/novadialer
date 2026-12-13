/**
 * Ajustes de aplicación (clave/valor en app_settings).
 * - global_outbound_trunk: tronco de salida global
 * - sip_trunk_*: configuración del trunk SIP de salida (host, user, pass, port, fromuser, name)
 */
const db = require('./db');

const KEY_GLOBAL_OUTBOUND = 'global_outbound_trunk';
const KEY_TRUNK_HOST      = 'sip_trunk_host';
const KEY_TRUNK_PORT      = 'sip_trunk_port';
const KEY_TRUNK_USERNAME  = 'sip_trunk_username';
const KEY_TRUNK_PASSWORD  = 'sip_trunk_password';
const KEY_TRUNK_FROMUSER  = 'sip_trunk_fromuser';
const KEY_TRUNK_NAME      = 'sip_trunk_name';
const KEY_TRUNK_REGISTER  = 'sip_trunk_register';
const KEY_OTP_VOICE_MSG   = 'otp_voice_message';

const DEFAULT_OTP_VOICE_MSG = 'Please enter your verification code followed by the pound key';

/** Solo mystic-trunk. Valores antiguos se normalizan a mystic. */
function normalizeGlobalOutbound(raw) {
  const v = String(raw == null ? '' : raw).toLowerCase().trim();
  if (v === 'auto') return 'auto';
  return 'mystic';
}

async function getSetting(key, defaultVal = '') {
  try {
    const r = await db.pool.query(
      `SELECT setting_value FROM app_settings WHERE setting_key = $1 LIMIT 1`,
      [key]
    );
    if (!r.rows?.length) return defaultVal;
    return String(r.rows[0].setting_value ?? defaultVal);
  } catch {
    return defaultVal;
  }
}

async function setSetting(key, value) {
  const val = String(value == null ? '' : value);
  const ex = await db.pool.query(
    `SELECT 1 FROM app_settings WHERE setting_key = $1 LIMIT 1`, [key]
  );
  if (ex.rows?.length) {
    await db.pool.query(
      `UPDATE app_settings SET setting_value = $1 WHERE setting_key = $2`,
      [val, key]
    );
  } else {
    await db.pool.query(
      `INSERT INTO app_settings (setting_key, setting_value) VALUES ($1, $2)`,
      [key, val]
    );
  }
  return val;
}

async function getGlobalOutboundTrunk() {
  return normalizeGlobalOutbound(await getSetting(KEY_GLOBAL_OUTBOUND, 'auto'));
}

async function setGlobalOutboundTrunk(value) {
  const normalized = normalizeGlobalOutbound(value);
  await setSetting(KEY_GLOBAL_OUTBOUND, normalized);
  return normalized;
}

/**
 * Devuelve la configuración actual del trunk SIP de salida.
 */
async function getTrunkConfig() {
  return {
    host:     await getSetting(KEY_TRUNK_HOST,     'voip.mysticsolutions.xyz'),
    port:     await getSetting(KEY_TRUNK_PORT,     '5060'),
    username: await getSetting(KEY_TRUNK_USERNAME, 'richard22'),
    password: await getSetting(KEY_TRUNK_PASSWORD, ''),
    fromuser: await getSetting(KEY_TRUNK_FROMUSER, 'richard22'),
    name:     await getSetting(KEY_TRUNK_NAME,     'Mystic Solutions'),
    register: await getSetting(KEY_TRUNK_REGISTER, 'true'),
  };
}

/**
 * Guarda la configuración del trunk SIP.
 */
async function setTrunkConfig({ host, port, username, password, fromuser, name, register }) {
  if (!host || !username) throw new Error('host y username son obligatorios');
  await setSetting(KEY_TRUNK_HOST,     String(host).trim());
  await setSetting(KEY_TRUNK_PORT,     String(port || '5060').trim());
  await setSetting(KEY_TRUNK_USERNAME, String(username).trim());
  if (password != null && String(password).trim() !== '') {
    await setSetting(KEY_TRUNK_PASSWORD, String(password).trim());
  }
  await setSetting(KEY_TRUNK_FROMUSER, String(fromuser || username).trim());
  await setSetting(KEY_TRUNK_NAME,     String(name || host).trim());
  await setSetting(KEY_TRUNK_REGISTER, register !== false && register !== 'false' ? 'true' : 'false');
  return getTrunkConfig();
}

/**
 * Mensaje de voz que se lee durante las llamadas de verificación OTP.
 * Se envía al agente de Asterisk como variable de canal (OTP_VOICE_MSG).
 * No debe contener comas ni saltos de línea (rompen el protocolo AMI/Originate).
 */
function sanitizeOtpVoiceMessage(raw) {
  let v = String(raw == null ? '' : raw)
    .replace(/[\r\n]+/g, ' ')
    .replace(/,/g, ';')
    .trim()
    .slice(0, 300);
  return v || DEFAULT_OTP_VOICE_MSG;
}

async function getOtpVoiceMessage() {
  return sanitizeOtpVoiceMessage(await getSetting(KEY_OTP_VOICE_MSG, DEFAULT_OTP_VOICE_MSG));
}

async function setOtpVoiceMessage(value) {
  const val = sanitizeOtpVoiceMessage(value);
  await setSetting(KEY_OTP_VOICE_MSG, val);
  return val;
}

module.exports = {
  KEY_GLOBAL_OUTBOUND,
  getGlobalOutboundTrunk,
  setGlobalOutboundTrunk,
  normalizeGlobalOutbound,
  getTrunkConfig,
  setTrunkConfig,
  DEFAULT_OTP_VOICE_MSG,
  getOtpVoiceMessage,
  setOtpVoiceMessage,
};
