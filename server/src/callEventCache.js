/**
 * callEventCache.js
 *
 * Cache in-memory de eventos de llamada para el Phone Widget.
 * Almacena cada intento de llamada (authorized O denied) durante TTL_MS milisegundos.
 * No requiere cambios de esquema en la BD.
 *
 * Clave: String(userId) → permite una llamada activa por usuario a la vez.
 * Si el mismo usuario inicia dos llamadas en paralelo, la segunda sobreescribe la primera.
 */

/**
 * TTL por tipo de evento:
 * - DENY (authorized=false): 30 s — solo muestra el logo brevemente mientras el usuario
 *   ve el BUSY/DENY en su softphone, luego vuelve a lock screen.
 * - OK  (authorized=true):  hasta que /finalize lo limpie, con tope de seguridad de 4 h.
 *   Si el servidor se reinicia, el cache se pierde y el widget queda en lock screen
 *   hasta que Asterisk llame de nuevo a /authorize.
 */
const TTL_DENIED_MS =   30_000; //  30 segundos para llamadas denegadas
const TTL_MAX_OK_MS = 4 * 60 * 60 * 1000; // 4 h tope de seguridad para autorizadas

/** @type {Map<string, { id: string, destination: string, username: string, createdAt: string, authorized: boolean }>} */
const _events = new Map();

/**
 * Registra o actualiza la llamada activa de un usuario.
 * @param {number|string} userId
 * @param {string} destination  número destino (tal cual llega de Asterisk)
 * @param {string} username     username del usuario
 * @param {boolean} authorized  true = sesión creada (OK), false = llamada denegada (DENY)
 */
function setCallEvent(userId, destination, username, authorized) {
  _events.set(String(userId), {
    id: `cev_${userId}_${Date.now()}`,
    destination: String(destination ?? ''),
    username:    String(username    ?? ''),
    createdAt:   new Date().toISOString(),
    authorized,
  });
}

/**
 * Devuelve todos los eventos vigentes (no expirados).
 * Purga automáticamente los expirados según su tipo.
 * @returns {{ userId: string, id: string, destination: string, username: string, createdAt: string, authorized: boolean }[]}
 */
function getRecentCallEvents() {
  const now = Date.now();
  const result = [];
  for (const [userId, ev] of _events.entries()) {
    const age = now - new Date(ev.createdAt).getTime();
    const ttl = ev.authorized ? TTL_MAX_OK_MS : TTL_DENIED_MS;
    if (age > ttl) {
      _events.delete(userId);
    } else {
      result.push({ userId, ...ev });
    }
  }
  return result;
}

/**
 * Elimina el evento de un usuario (llamada finalizada por /finalize).
 * @param {number|string} userId
 */
function clearCallEvent(userId) {
  _events.delete(String(userId));
}

module.exports = { setCallEvent, getRecentCallEvents, clearCallEvent };
