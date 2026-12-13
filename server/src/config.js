/**
 * Configuración centralizada. Usar en todas las rutas para no repetir JWT_SECRET ni filtrar errores.
 */
const isProd = process.env.NODE_ENV === 'production';

const JWT_SECRET = process.env.JWT_SECRET || 'cambiar-en-produccion';
/** Caducidad del token (ej. 12h, 1d, 7d). Más corto = menos ventana si roban el token. */
const JWT_EXPIRES_IN = (process.env.JWT_EXPIRES_IN || '7d').trim();
const ADMIN_USERS = (process.env.ADMIN_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);

/** Coincide usuario de BD con lista ADMIN_USERS (insensible a mayúsculas). */
function isAdminUsername(username) {
  const u = String(username || '').trim().toLowerCase();
  if (!u) return false;
  return ADMIN_USERS.some((a) => String(a || '').trim().toLowerCase() === u);
}

/**
 * Encargados (MANAGER_USERS, separados por coma): gestionan clientes y saldos desde el panel,
 * pero NO ven trunk, proveedor ni costos, y no pueden tocar cuentas admin ni de otros encargados.
 * Un usuario que esta en ADMIN_USERS siempre cuenta como admin, nunca como encargado.
 */
const MANAGER_USERS = (process.env.MANAGER_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);
function isManagerUsername(username) {
  const u = String(username || '').trim().toLowerCase();
  if (!u || isAdminUsername(u)) return false;
  return MANAGER_USERS.some((a) => String(a || '').trim().toLowerCase() === u);
}

// JWT en producción: validación estricta en middleware/security.js → checkJwtSecret() (abort si es débil)

if (isProd && !process.env.ADMIN_USERS) {
  console.error('[SECURITY] CRÍTICO: ADMIN_USERS no está configurado. Define ADMIN_USERS en Railway con tu usuario administrador.');
}

/** Dominio/servidor SIP del dialer (tu marca). Los clientes usan este valor en MicroSIP; no ven al proveedor. Ej: novadialer.com, sip.novadialer.com */
const DEFAULT_SIP_SERVER = (process.env.NOVADIALER_SIP_SERVER || process.env.DEFAULT_SIP_SERVER || '').trim();

/** ASTERISK_SYNC_URL y ASTERISK_SYNC_SECRET se leen en sipdevices.js en runtime para no exigirlos en el build (Railpack). */

/** En producción no exponer err.message al cliente; en desarrollo sí para depurar. */
function safeError(err) {
  if (isProd) return 'Error en el servidor';
  return err && typeof err.message === 'string' ? err.message : 'Error en el servidor';
}

module.exports = {
  isProd,
  JWT_SECRET,
  JWT_EXPIRES_IN,
  ADMIN_USERS,
  MANAGER_USERS,
  isAdminUsername,
  isManagerUsername,
  DEFAULT_SIP_SERVER,
  safeError,
};
