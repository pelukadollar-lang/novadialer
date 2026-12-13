/**
 * Plan especial trunk "tornillo_v1" — solo usuarios con fila activa en sip_trunk_clients.
 * Tarifa fija USD 2 por minuto, cobrada por segundo exacto (sin bloques ni redondeo).
 *
 * Ejemplos: 10s→$0.33; 30s→$1.00; 45s→$1.50; 60s→$2.00; 90s→$3.00.
 */
const PLAN_ID = 'tornillo_v1';
const BLOCK_SECONDS = 1;
const USD_PER_MIN = 2;
const USD_PER_SECOND = USD_PER_MIN / 60;

function isTornilloPlan(plan) {
  return String(plan || '').trim().toLowerCase() === PLAN_ID;
}

function tornilloBilledUsd(billSec) {
  const s = Math.max(0, parseInt(billSec, 10) || 0);
  if (s <= 0) return 0;
  return Number((s * USD_PER_SECOND).toFixed(6));
}

/** Segundos que cubre un monto en USD (floor; 1e-9 evita perder un segundo por redondeo de coma flotante). */
function secondsForUsd(usd) {
  const v = Number(usd);
  if (!Number.isFinite(v) || v < USD_PER_SECOND - 1e-9) return 0;
  return Math.floor(v / USD_PER_SECOND + 1e-9);
}

/** Máximos segundos de conversación que el saldo puede cubrir. */
function tornilloMaxAffordableSeconds(balance) {
  return secondsForUsd(balance);
}

function tornilloReserveUsdForMaxSeconds(maxSeconds) {
  return tornilloBilledUsd(maxSeconds);
}

/** Invierte reserva USD → segundos máximos autorizados (mismo criterio que al autorizar). */
function tornilloMaxSecondsForReserve(reservedUsd) {
  return secondsForUsd(reservedUsd);
}

module.exports = {
  PLAN_ID,
  BLOCK_SECONDS,
  USD_PER_MIN,
  USD_PER_SECOND,
  isTornilloPlan,
  tornilloBilledUsd,
  tornilloMaxAffordableSeconds,
  tornilloReserveUsdForMaxSeconds,
  tornilloMaxSecondsForReserve,
};
