/**
 * resellerTiers.js — Niveles automáticos de tarifa por volumen de recarga.
 *
 * Configura en Railway:
 *   RESELLER_TIER2_MIN_USD=1000   RESELLER_TIER2_RATE=0.37
 *   RESELLER_TIER3_MIN_USD=5000   RESELLER_TIER3_RATE=0.33
 *
 * Si no están configurados, no hay tiers automáticos (el admin asigna tarifa manualmente).
 * El sistema SOLO baja la tarifa (nunca la sube), por si el admin dio un trato especial mejor.
 */
const db = require('./db');

function getResellerTierRate(totalReloadedUsd) {
  const total = Number(totalReloadedUsd || 0);
  const t3Min  = Number(process.env.RESELLER_TIER3_MIN_USD  || 0);
  const t3Rate = Number(process.env.RESELLER_TIER3_RATE      || 0);
  const t2Min  = Number(process.env.RESELLER_TIER2_MIN_USD  || 0);
  const t2Rate = Number(process.env.RESELLER_TIER2_RATE      || 0);

  if (t3Rate > 0 && t3Min > 0 && total >= t3Min) {
    return { tier: 3, rate: t3Rate, nextTierMin: null, nextTierRate: null };
  }
  if (t2Rate > 0 && t2Min > 0 && total >= t2Min) {
    return { tier: 2, rate: t2Rate, nextTierMin: t3Min > 0 ? t3Min : null, nextTierRate: t3Rate > 0 ? t3Rate : null };
  }
  return { tier: 1, rate: null, nextTierMin: t2Min > 0 ? t2Min : null, nextTierRate: t2Rate > 0 ? t2Rate : null };
}

/**
 * Tras cada recarga de un reseller: comprueba si subió de nivel
 * y actualiza su tarifa automáticamente si la nueva es más baja (mejor).
 */
async function checkAndUpgradeResellerTier(userId) {
  try {
    const r = await db.pool.query(
      'SELECT reseller_rate_usd_per_min, total_reloaded_usd FROM users WHERE id = $1 LIMIT 1',
      [userId]
    );
    const row = r.rows[0];
    if (!row || row.reseller_rate_usd_per_min == null) return null; // no es reseller

    const currentRate   = Number(row.reseller_rate_usd_per_min);
    const totalReloaded = Number(row.total_reloaded_usd || 0);
    const tierInfo      = getResellerTierRate(totalReloaded);

    if (!tierInfo.rate || tierInfo.rate >= currentRate) {
      return { upgraded: false, tier: tierInfo.tier, currentRate };
    }

    await db.pool.query(
      'UPDATE users SET reseller_rate_usd_per_min = $1 WHERE id = $2',
      [tierInfo.rate, userId]
    );
    console.log(`[resellerTiers] userId=${userId} → tier ${tierInfo.tier}: $${currentRate} → $${tierInfo.rate}/min`);
    return { upgraded: true, oldRate: currentRate, newRate: tierInfo.rate, tier: tierInfo.tier };
  } catch (err) {
    console.error('[resellerTiers] error:', err.message);
    return null;
  }
}

module.exports = { getResellerTierRate, checkAndUpgradeResellerTier };
