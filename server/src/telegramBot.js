/**
 * Bot de Telegram (@GlizzyZaza_bot). Usa "long polling" (getUpdates), así que no necesita
 * una URL pública ni webhook: funciona igual en local y en Railway con solo el token.
 *
 * Reglas de seguridad de este bot:
 *  - Nunca pide ni acepta contraseñas de la cuenta. La vinculación se hace con un código
 *    de un solo uso de 6 dígitos generado en el panel web (telegramLink.js).
 *  - No permite cambiar la contraseña de la cuenta ni ver la contraseña SIP en texto plano.
 *  - Los mensajes que contienen el código de vinculación se intentan borrar tras usarlos.
 */
const db = require('./db');
const telegramLink = require('./telegramLink');
const { createOxapayInvoice } = require('./oxapayInvoice');
const { syncToAsterisk } = require('./asteriskSync');

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const API = TOKEN ? `https://api.telegram.org/bot${TOKEN}` : null;
let running = false;
let offset = 0;

function normalizeCallerNumber(v) { return String(v || '').replace(/\D/g, ''); }

async function tg(method, body) {
  const r = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(20000),
  });
  return r.json().catch(() => ({ ok: false }));
}
const send = (chatId, text, extra) => tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...extra });
const tryDelete = (chatId, messageId) => tg('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {});

// Límite simple de intentos por chat, para /vincular y acciones sensibles (recarga, caller id)
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const e = hits.get(key) || { n: 0, first: now, until: 0 };
  if (e.until && e.until > now) return true; // ya bloqueado: sigue bloqueado hasta que expire
  if (e.until && e.until <= now) { e.n = 0; e.until = 0; e.first = now; } // el bloqueo ya expiró: reinicia
  else if (now - e.first > windowMs) { e.n = 0; e.first = now; } // ventana vencida sin haberse bloqueado: reinicia
  e.n += 1;
  if (e.n > max) e.until = now + windowMs;
  hits.set(key, e);
  return e.n > max;
}

const HELP = `<b>🤖 Glizzy Zaza — Menú</b>

<b>💰 Cuenta</b>
<code>/saldo</code>
   Ver tu saldo disponible

<code>/llamadas</code>
   Tus últimas 5 llamadas

<b>📞 Configuración</b>
<code>/callerid 16097822030</code>
   Cambiar tu número de Caller ID (solo dígitos)

<b>💳 Pagos</b>
<code>/recargar 20</code>
   Generar un link de pago (monto en USD)

<b>🔗 Vínculo con tu cuenta</b>
<code>/vincular 123456</code>
   Vincular con el código de 6 dígitos (Settings → Telegram, en la web)

<code>/desvincular</code>
   Desvincular esta cuenta del bot

<code>/ayuda</code>
   Mostrar este menú`;

async function requireLinkedUser(chatId) {
  const userId = await telegramLink.getUserIdByChat(chatId);
  if (!userId) {
    await send(chatId, 'Esta cuenta de Telegram no está vinculada todavía.\n\nEn la web, entra a <b>Settings → Vincular Telegram</b>, genera un código y escríbeme <code>/vincular 123456</code>.');
    return null;
  }
  const u = await db.pool.query('SELECT id, username, status, balance_usd FROM users WHERE id = $1', [userId]);
  if (!u.rows.length) return null;
  if (String(u.rows[0].status || '').toLowerCase() === 'suspended') {
    await send(chatId, 'Tu cuenta está suspendida. Contacta al administrador.');
    return null;
  }
  return u.rows[0];
}

async function handleStart(chatId) {
  await send(chatId, `¡Hola! Soy el bot de <b>Glizzy Zaza</b>.\n\n${HELP}`);
}

async function handleVincular(chatId, msg, args, username) {
  if (limited(`link_${chatId}`, 5, 10 * 60000)) {
    await send(chatId, 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.');
    return;
  }
  const code = String(args[0] || '').trim();
  if (!/^\d{6}$/.test(code)) {
    await send(chatId, 'Formato: <code>/vincular 123456</code> (el código de 6 dígitos que generaste en la web).');
    return;
  }
  const r = await telegramLink.consumeLinkCode(code, chatId, username);
  if (msg?.message_id) tryDelete(chatId, msg.message_id); // el código ya no debe quedar visible en el chat
  if (r.ok) {
    const u = await db.pool.query('SELECT username FROM users WHERE id = $1', [r.user_id]);
    await send(chatId, `✅ Cuenta vinculada${u.rows[0] ? `: <b>${u.rows[0].username}</b>` : ''}.\n\n${HELP}`);
  } else if (r.reason === 'expired') {
    await send(chatId, '❌ Ese código ya expiró. Genera uno nuevo en la web (Settings → Vincular Telegram).');
  } else if (r.reason === 'chat_taken') {
    await send(chatId, '❌ Este Telegram ya está vinculado a otra cuenta. Usa /desvincular primero.');
  } else if (r.reason === 'user_taken') {
    await send(chatId, '❌ Esa cuenta ya está vinculada a otro Telegram. Desvincúlala desde la web o con /desvincular en ese chat.');
  } else {
    await send(chatId, '❌ Código inválido. Revisa que lo copiaste bien, o genera uno nuevo en la web.');
  }
}

async function handleDesvincular(chatId) {
  await telegramLink.unlinkByChat(chatId);
  await send(chatId, 'Listo, esta cuenta de Telegram quedó desvinculada.');
}

async function handleSaldo(chatId) {
  const u = await requireLinkedUser(chatId);
  if (!u) return;
  await send(chatId, `💰 Saldo de <b>${u.username}</b>: $${Number(u.balance_usd || 0).toFixed(2)} USD`);
}

async function handleLlamadas(chatId) {
  const u = await requireLinkedUser(chatId);
  if (!u) return;
  const r = await db.pool.query(
    'SELECT phone, status, created_at FROM calls WHERE user_id = $1 ORDER BY id DESC LIMIT 5',
    [u.id]
  );
  if (!r.rows.length) { await send(chatId, 'Todavía no tienes llamadas registradas.'); return; }
  const lines = r.rows.map((c) => `• ${c.phone || '—'} — ${c.status || '—'} (${c.created_at})`);
  await send(chatId, `📞 Últimas llamadas de <b>${u.username}</b>:\n${lines.join('\n')}`);
}

async function handleCallerId(chatId, args) {
  const u = await requireLinkedUser(chatId);
  if (!u) return;
  if (limited(`cid_${chatId}`, 8, 10 * 60000)) {
    await send(chatId, 'Demasiados cambios seguidos. Espera unos minutos.');
    return;
  }
  const num = normalizeCallerNumber(args[0]);
  if (num.length < 7 || num.length > 15) {
    await send(chatId, 'Formato: <code>/callerid 16097822030</code> (solo dígitos, 7 a 15).');
    return;
  }
  const dev = await db.pool.query('SELECT id FROM sip_devices WHERE user_id = $1 ORDER BY id ASC LIMIT 1', [u.id]);
  if (!dev.rows.length) { await send(chatId, 'Todavía no tienes un dispositivo SIP creado. Entra primero a la web.'); return; }
  await db.pool.query('UPDATE sip_devices SET caller_number = $1, modified_at = CURRENT_TIMESTAMP WHERE id = $2', [num, dev.rows[0].id]);
  syncToAsterisk().catch(() => {});
  await send(chatId, `✅ Caller ID actualizado a <b>${num}</b>.`);
}

async function handleRecargar(chatId, args) {
  const u = await requireLinkedUser(chatId);
  if (!u) return;
  if (limited(`topup_${chatId}`, 5, 10 * 60000)) {
    await send(chatId, 'Demasiados intentos seguidos. Espera unos minutos.');
    return;
  }
  const amount = Number(args[0]);
  if (!amount || amount <= 0) {
    await send(chatId, 'Formato: <code>/recargar 20</code> (monto en USD).');
    return;
  }
  const r = await createOxapayInvoice(u.id, amount);
  if (!r.ok) { await send(chatId, `❌ ${r.message}`); return; }
  await send(chatId, `💳 Link de pago por $${amount.toFixed(2)} USD:\n${r.payment_url}\n\nVálido por 2 horas. El saldo se acredita solo al confirmarse el pago.`);
}

async function handleUpdate(update) {
  const msg = update.message;
  if (!msg || !msg.text) return;
  const chatId = msg.chat.id;
  const username = msg.from?.username || null;
  const text = msg.text.trim();
  const [cmdRaw, ...args] = text.split(/\s+/);
  const cmd = cmdRaw.toLowerCase().replace(/@.*/, '');
  try {
    if (cmd === '/start') return await handleStart(chatId);
    if (cmd === '/ayuda' || cmd === '/help') return await send(chatId, HELP);
    if (cmd === '/vincular') return await handleVincular(chatId, msg, args, username);
    if (cmd === '/desvincular') return await handleDesvincular(chatId);
    if (cmd === '/saldo') return await handleSaldo(chatId);
    if (cmd === '/llamadas') return await handleLlamadas(chatId);
    if (cmd === '/callerid') return await handleCallerId(chatId, args);
    if (cmd === '/recargar') return await handleRecargar(chatId, args);
    await send(chatId, `No entendí ese comando.\n\n${HELP}`);
  } catch (err) {
    console.error('[telegramBot] handleUpdate:', err.message);
    await send(chatId, 'Ocurrió un error. Intenta de nuevo en un momento.').catch(() => {});
  }
}

async function pollLoop() {
  while (running) {
    try {
      const r = await tg('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
      if (r.ok && Array.isArray(r.result)) {
        for (const update of r.result) {
          offset = update.update_id + 1;
          await handleUpdate(update);
        }
      } else if (!r.ok) {
        console.error('[telegramBot] getUpdates:', r.description || r);
        await new Promise((res) => setTimeout(res, 5000));
      }
    } catch (err) {
      console.error('[telegramBot] poll error:', err.message);
      await new Promise((res) => setTimeout(res, 5000));
    }
  }
}

function start() {
  if (!TOKEN) {
    console.log('[telegramBot] TELEGRAM_BOT_TOKEN no configurado; bot desactivado.');
    return { ok: false, skipped: true };
  }
  if (running) return { ok: true, already: true };
  running = true;
  tg('getMe').then((r) => console.log('[telegramBot] Iniciado:', r.result?.username ? '@' + r.result.username : r)).catch(() => {});
  pollLoop();
  return { ok: true };
}

function stop() { running = false; }

module.exports = { start, stop, handleUpdate, _test: { limited, hits } };
