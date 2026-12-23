#!/usr/bin/env node
/**
 * Agente de sincronización NovaDialer → Asterisk (VERSIÓN MULTI-TRUNK)
 * Ejecutar en tu servidor (Droplet) donde corre Asterisk.
 *
 * ⚠️ IMPORTANTE: este archivo es una REFERENCIA de cómo debe comportarse el agente
 * a partir de ahora. Tu agente real en el VPS puede tener diferencias (por ejemplo
 * ya soporta /sync-trunk para el trunk global "Mystic" vía el Trunk Switcher del panel).
 * No lo sobrescribas a ciegas: usa esto como guía para actualizar el archivo real que
 * corre en tu droplet, conservando lo que ya tengas funcionando para /sync-trunk.
 *
 * QUÉ CAMBIÓ EN EL BACKEND (Railway) — NovaDialer ahora envía a POST /sync:
 *   {
 *     secret: "...",
 *     devices: [
 *       { sip_username, caller_name, caller_number, sip_password, outbound_trunk },
 *       ...
 *     ],
 *     trunks: [
 *       { slug: "reseller-12", host, port, username, password, fromuser, name },
 *       ...
 *     ]
 *   }
 *
 * - `devices[].outbound_trunk` es "novadialer-trunk" (el trunk global/Mystic, como siempre)
 *   o "reseller-<id>" si ese usuario (o el reseller que lo creó) tiene un trunk propio asignado.
 * - `trunks` trae SOLO los trunks custom que están en uso ahora mismo (arreglo puede venir vacío).
 *
 * Lo que el agente debe hacer distinto a partir de ahora:
 *   1. Por cada trunk en `trunks[]`, escribir un peer SIP saliente + registro (igual que ya
 *      hace para el trunk Mystic) y un context propio, ej: from-internal-reseller-12.
 *   2. Cada extensión en `devices[]` debe usar `context=from-internal` si outbound_trunk es
 *      "novadialer-trunk", o `context=from-internal-<outbound_trunk>` si es un trunk custom.
 *   3. El dialplan de cada context custom debe marcar por el trunk correspondiente en vez
 *      de por el trunk Mystic (mismo patrón de Dial() que ya usas en from-internal, solo
 *      cambiando el nombre del trunk/peer al que se manda la llamada).
 *
 * Uso:
 *   SECRET=tu-secreto PORT=9999 node asterisk-sync-agent.js
 *
 * En NovaDialer (Railway) ya está configurado:
 *   ASTERISK_SYNC_URL=http://<tu-ip>:9999/sync
 *   ASTERISK_SYNC_SECRET=tu-secreto
 */

const http = require('http');
const fs = require('fs');
const { execSync } = require('child_process');

const PORT = parseInt(process.env.PORT || '9999', 10);
const SECRET = (process.env.SECRET || process.env.ASTERISK_SYNC_SECRET || '').trim();
const SIP_NOVADIALER_CONF        = process.env.SIP_NOVADIALER_CONF        || '/etc/asterisk/sip_novadialer.conf';
const SIP_NOVADIALER_TRUNKS_CONF = process.env.SIP_NOVADIALER_TRUNKS_CONF || '/etc/asterisk/sip_novadialer_reseller_trunks.conf';
const EXTENSIONS_NOVADIALER_CONF = process.env.EXTENSIONS_NOVADIALER_CONF || '/etc/asterisk/extensions_novadialer_reseller.conf';

if (!SECRET) {
  console.error('Define SECRET o ASTERISK_SYNC_SECRET');
  process.exit(1);
}

/** context de la extensión: 'from-internal' (Mystic/global) o 'from-internal-<slug>' (trunk custom del reseller) */
function contextForDevice(outboundTrunk) {
  if (!outboundTrunk || outboundTrunk === 'novadialer-trunk') return 'from-internal';
  return `from-internal-${outboundTrunk}`;
}

function buildSipNovadialerConf(devices) {
  const lines = [
    '; Generado por NovaDialer - no editar a mano',
    '; context=from-internal → trunk global (Mystic). context=from-internal-<slug> → trunk propio del reseller.',
    '',
  ];
  for (const d of devices) {
    const ext = (d.sip_username || '').toString().trim();
    if (!ext) continue;
    const name = (d.caller_name || d.caller_number || ext).toString().replace(/"/g, "'");
    const num = (d.caller_number || ext).toString().replace(/\D/g, '') || ext;
    const secret = (d.sip_password || '').toString().trim() || 'ChangeMe' + ext;
    const ctx = contextForDevice(d.outbound_trunk);
    lines.push(`[${ext}]`);
    lines.push('type=friend');
    lines.push('host=dynamic');
    lines.push('nat=yes');
    lines.push(`secret=${secret}`);
    lines.push(`context=${ctx}`);
    lines.push('dtmfmode=rfc2833');
    lines.push(`callerid="${name}" <${num}>`);
    lines.push(`accountcode=${ext}`);
    // Bloqueo por IP (lo activa el admin por cuenta): solo esa IP/red puede registrar y llamar.
    const allowed = (d.allowed_ip || '').toString().trim();
    if (/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(allowed)) {
      lines.push('deny=0.0.0.0/0.0.0.0');
      lines.push(`permit=${allowed}`);
    }
    // Límite opcional de llamadas simultáneas por cuenta (variable de entorno SIP_CALL_LIMIT, 0 = sin límite)
    const callLimit = parseInt(process.env.SIP_CALL_LIMIT || '0', 10);
    if (callLimit > 0) lines.push(`call-limit=${callLimit}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Peer SIP saliente (registro incluido) para cada trunk custom de reseller */
function buildTrunksConf(trunks) {
  const lines = [
    '; Generado por NovaDialer - no editar a mano',
    '; Un peer + registro por cada trunk custom de reseller en uso.',
    '',
  ];
  for (const t of trunks) {
    const slug = (t.slug || '').toString().trim();
    if (!slug || !t.host || !t.username) continue;
    const port = t.port || '5060';
    lines.push(`[${slug}]`);
    lines.push('type=peer');
    lines.push(`host=${t.host}`);
    lines.push(`port=${port}`);
    lines.push(`username=${t.username}`);
    lines.push(`secret=${t.password || ''}`);
    lines.push(`fromuser=${t.fromuser || t.username}`);
    lines.push('insecure=port,invite');
    lines.push('qualify=yes');
    lines.push('disallow=all');
    lines.push('allow=ulaw,alaw,g729');
    lines.push('');
    lines.push(`register => ${t.username}:${(t.password || '').toString().replace(/:/g, '%3A')}@${t.host}:${port}/${t.username}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Dialplan: un context from-internal-<slug> por trunk, que marca saliendo por ese trunk/peer */
function buildExtensionsConf(trunks) {
  const lines = [
    '; Generado por NovaDialer - no editar a mano',
    '; Copia el patrón de marcado (_X.) del context [from-internal] real que ya tengas;',
    '; aquí solo se cambia el nombre del trunk al que se manda el Dial().',
    '',
  ];
  for (const t of trunks) {
    const slug = (t.slug || '').toString().trim();
    if (!slug) continue;
    lines.push(`[from-internal-${slug}]`);
    lines.push(`include => from-internal-custom`); // ajusta si tu context base tiene otro nombre
    lines.push(`exten => _X.,1,Dial(SIP/\${EXTEN}@${slug},60)`);
    lines.push('exten => _X.,n,Hangup()');
    lines.push('');
  }
  return lines.join('\n');
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/sync') {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }

  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    console.log('[NovaDialer sync] POST /sync recibido');
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
      return;
    }
    if (data.secret !== SECRET) {
      console.log('[NovaDialer sync] Rechazado: secret no coincide');
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid secret' }));
      return;
    }
    const devices = Array.isArray(data.devices) ? data.devices : [];
    const trunks  = Array.isArray(data.trunks) ? data.trunks : [];
    try {
      fs.writeFileSync(SIP_NOVADIALER_CONF, buildSipNovadialerConf(devices), 'utf8');
      fs.writeFileSync(SIP_NOVADIALER_TRUNKS_CONF, buildTrunksConf(trunks), 'utf8');
      fs.writeFileSync(EXTENSIONS_NOVADIALER_CONF, buildExtensionsConf(trunks), 'utf8');
      execSync('asterisk -rx "sip reload"', { stdio: 'inherit' });
      execSync('asterisk -rx "dialplan reload"', { stdio: 'inherit' });
      console.log(`[NovaDialer sync] OK: ${devices.length} dispositivos, ${trunks.length} trunk(s) custom`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, devices: devices.length, trunks: trunks.length }));
    } catch (err) {
      console.error(err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('NovaDialer Asterisk sync agent (multi-trunk) listening on port', PORT);
});
