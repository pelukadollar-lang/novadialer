const db = require('./db');
const { applyReloadWithLoyalty } = require('./loyalty');

/**
 * Acredita balance por un invoice OxaPay si aún no existe payment con reference = track_id.
 * @param {string} trackId
 * @param {{ markPaid?: boolean }} opts - si true, marca invoice como paid (uso admin tras verificar en OxaPay)
 */
async function creditOxapayTrack(trackId, opts = {}) {
  const tid = String(trackId || '').trim();
  if (!tid) return { ok: false, code: 'missing_track', message: 'Falta track_id' };

  const inv = await db.pool.query(
    `SELECT user_id, amount_usd FROM oxapay_invoices WHERE track_id = $1 LIMIT 1`,
    [tid]
  );
  if (!inv.rows.length) return { ok: false, code: 'not_found', message: 'No hay invoice con ese track_id' };

  const userId = inv.rows[0].user_id;
  const amt = Number(inv.rows[0].amount_usd);
  if (!amt || amt <= 0) return { ok: false, code: 'bad_amount', message: 'Monto inválido en invoice' };

  const exists = await db.pool.query(`SELECT id FROM payments WHERE reference = $1 LIMIT 1`, [tid]);
  if (exists.rows.length) {
    return { ok: true, code: 'already_credited', amount: amt, userId };
  }

  await db.pool.query(
    `INSERT INTO payments (user_id, amount_usd, method, reference) VALUES ($1,$2,$3,$4)`,
    [userId, amt, 'oxapay', tid]
  );
  await applyReloadWithLoyalty(userId, amt);

  if (opts.markPaid) {
    await db.pool.query(
      `UPDATE oxapay_invoices SET status = 'paid', paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP) WHERE track_id = $1`,
      [tid]
    );
  }

  return { ok: true, code: 'credited', amount: amt, userId };
}

module.exports = { creditOxapayTrack };
