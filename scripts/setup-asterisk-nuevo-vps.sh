#!/usr/bin/env bash
# Instala Asterisk + dialplan de billing + agente de sync en un VPS NUEVO
# (pensado para el free tier de Oracle Cloud / GCP, pero sirve en cualquier Ubuntu 22.04 x86_64/arm64).
#
# Ejecutar como root en el servidor NUEVO (no en el droplet viejo):
#   curl -fsSL https://raw.githubusercontent.com/Notprivacy/NovaDialer-/main/scripts/setup-asterisk-nuevo-vps.sh | bash -s -- \
#     --sync-secret TU_ASTERISK_SYNC_SECRET \
#     --billing-secret TU_NOVADIALER_BILLING_SECRET \
#     --trunk-host sip.callspoofing.org --trunk-user TU_USUARIO --trunk-pass TU_PASSWORD
#
# O define las variables de entorno equivalentes y ejecútalo sin flags:
#   ASTERISK_SYNC_SECRET=... NOVADIALER_BILLING_SECRET=... TRUNK_HOST=... TRUNK_USER=... TRUNK_PASS=... bash setup-asterisk-nuevo-vps.sh
#
# Qué hace:
#   1. Instala Asterisk desde apt (Ubuntu 22.04 trae una versión con chan_sip todavía disponible).
#   2. Descarga y aplica docs/asterisk-sip.conf y docs/asterisk-from-internal-mystic-COMPLETO.conf de este repo.
#   3. Instala los scripts de billing (authorize/finalize) en /usr/local/bin.
#   4. Instala y arranca el agente de sincronización (systemd), igual que docs/install-sync-agent-on-vps.sh.
#   5. NO toca el droplet viejo. NO cambia DNS. NO borra nada en Railway.
#
# Después de correr este script, sigue con los pasos de PRUEBA del documento
# docs/MIGRACION-DIGITALOCEAN-A-GRATIS.md antes de cortar tráfico real.

set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/pelukadollar-lang/novadialer/main"

# ---- Parseo de flags ----
SYNC_SECRET="${ASTERISK_SYNC_SECRET:-}"
BILLING_SECRET="${NOVADIALER_BILLING_SECRET:-}"
TRUNK_HOST="${TRUNK_HOST:-}"
TRUNK_USER="${TRUNK_USER:-}"
TRUNK_PASS="${TRUNK_PASS:-}"
API_BASE="${NOVADIALER_API_BASE:-https://novadialer-production.up.railway.app}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sync-secret) SYNC_SECRET="$2"; shift 2 ;;
    --billing-secret) BILLING_SECRET="$2"; shift 2 ;;
    --trunk-host) TRUNK_HOST="$2"; shift 2 ;;
    --trunk-user) TRUNK_USER="$2"; shift 2 ;;
    --trunk-pass) TRUNK_PASS="$2"; shift 2 ;;
    --api-base) API_BASE="$2"; shift 2 ;;
    *) echo "Flag desconocido: $1"; exit 1 ;;
  esac
done

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Ejecuta como root: sudo bash $0 ..."
  exit 1
fi

missing=()
[[ -z "$SYNC_SECRET" ]] && missing+=("--sync-secret (o ASTERISK_SYNC_SECRET)")
[[ -z "$BILLING_SECRET" ]] && missing+=("--billing-secret (o NOVADIALER_BILLING_SECRET)")
[[ -z "$TRUNK_HOST" ]] && missing+=("--trunk-host (o TRUNK_HOST)")
[[ -z "$TRUNK_USER" ]] && missing+=("--trunk-user (o TRUNK_USER)")
[[ -z "$TRUNK_PASS" ]] && missing+=("--trunk-pass (o TRUNK_PASS)")
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "Faltan datos obligatorios:"
  printf '  %s\n' "${missing[@]}"
  echo ""
  echo "Los secretos deben ser IDÉNTICOS a los que ya están en Railway (ASTERISK_SYNC_SECRET, NOVADIALER_BILLING_SECRET)."
  echo "Los datos del trunk (host/usuario/password) son los que ya usa el droplet viejo hacia callspoofing.org"
  echo "— cópialos de /etc/asterisk/sip.conf en el servidor actual, no se guardan en este repo por seguridad."
  exit 1
fi

echo "[1/6] Instalando Asterisk..."
apt-get update -y
apt-get install -y asterisk curl python3

if ! asterisk -rx "module show like chan_sip" 2>/dev/null | grep -qi chan_sip; then
  echo "AVISO: no se detecta chan_sip.so cargado. Este proyecto usa chan_sip (no pjsip)."
  echo "Si tu Asterisk no lo trae (Asterisk 21+), instala Ubuntu 20.04 en su lugar o compila Asterisk 18.x."
fi

echo "[2/6] Descargando configuración base de sip.conf y extensions.conf..."
mkdir -p /etc/asterisk
curl -fsSL "$REPO_RAW/docs/asterisk-sip.conf" -o /tmp/novadialer-sip.conf
curl -fsSL "$REPO_RAW/docs/asterisk-from-internal-mystic-COMPLETO.conf" -o /tmp/novadialer-from-internal.conf

# Rellenar datos reales del trunk en la plantilla
sed -i \
  -e "s/TU_HOST_O_IP_DEL_PROVEEDOR/${TRUNK_HOST}/" \
  -e "s/TU_USUARIO_TRONCO/${TRUNK_USER}/" \
  -e "s/TU_PASSWORD_TRONCO/${TRUNK_PASS}/" \
  /tmp/novadialer-sip.conf

if [[ -f /etc/asterisk/sip.conf ]]; then
  cp -a /etc/asterisk/sip.conf "/etc/asterisk/sip.conf.bak.$(date +%Y%m%d%H%M%S)"
fi
cp /tmp/novadialer-sip.conf /etc/asterisk/sip.conf
grep -q 'sip_novadialer.conf' /etc/asterisk/sip.conf || echo '#include "sip_novadialer.conf"' >> /etc/asterisk/sip.conf
touch /etc/asterisk/sip_novadialer.conf

if [[ -f /etc/asterisk/extensions.conf ]]; then
  cp -a /etc/asterisk/extensions.conf "/etc/asterisk/extensions.conf.bak.$(date +%Y%m%d%H%M%S)"
else
  touch /etc/asterisk/extensions.conf
fi

python3 << 'PY'
import re
path = "/etc/asterisk/extensions.conf"
frag_path = "/tmp/novadialer-from-internal.conf"
with open(frag_path, "r", encoding="utf-8", errors="replace") as f:
    new_block = f.read().strip()
try:
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        content = f.read()
except FileNotFoundError:
    content = ""
pat = r"\[from-internal\][\s\S]*?(?=\n\[|\Z)"
if re.search(pat, content):
    content = re.sub(pat, new_block, content, count=1)
else:
    content = content.rstrip() + "\n\n" + new_block + "\n"
with open(path, "w", encoding="utf-8", newline="\n") as f:
    f.write(content)
print("OK: [from-internal] instalado en extensions.conf")
PY

echo "[3/6] Instalando scripts de billing (authorize/finalize)..."
curl -fsSL "$REPO_RAW/docs/novadialer-authorize.sh.example" -o /usr/local/bin/novadialer-authorize.sh
curl -fsSL "$REPO_RAW/docs/novadialer-finalize.sh.example" -o /usr/local/bin/novadialer-finalize.sh
sed -i \
  -e "s#PON_NOVADIALER_BILLING_SECRET_IGUAL_QUE_RAILWAY#${BILLING_SECRET}#" \
  -e "s#https://www.novadialer.us#${API_BASE}#" \
  /usr/local/bin/novadialer-authorize.sh
sed -i \
  -e "s#PON_EL_MISMO_SECRETO_QUE_RAILWAY#${BILLING_SECRET}#" \
  -e "s#https://www.novadialer.us#${API_BASE}#" \
  /usr/local/bin/novadialer-finalize.sh
chmod 755 /usr/local/bin/novadialer-authorize.sh /usr/local/bin/novadialer-finalize.sh

echo "[4/6] Instalando agente de sincronización (systemd)..."
mkdir -p /opt/novadialer
curl -fsSL -o /opt/novadialer/asterisk-sync-agent.js "$REPO_RAW/docs/asterisk-sync-agent.js"

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "  Node.js no encontrado, instalando via apt (nodejs)..."
  apt-get install -y nodejs npm
  NODE_BIN="$(command -v node)"
fi

cat > /etc/systemd/system/novadialer-sync-agent.service << EOF
[Unit]
Description=NovaDialer Asterisk sync agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/novadialer
Environment=SECRET=${SYNC_SECRET}
Environment=PORT=9999
ExecStart=${NODE_BIN} /opt/novadialer/asterisk-sync-agent.js
Restart=always
RestartSec=5
StartLimitIntervalSec=0

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable novadialer-sync-agent
systemctl restart novadialer-sync-agent

echo "[5/6] Recargando Asterisk..."
systemctl enable asterisk
systemctl restart asterisk
sleep 2
asterisk -rx "sip reload" || true
asterisk -rx "dialplan reload" || true

echo "[6/6] Verificación básica..."
sleep 1
if systemctl is-active --quiet novadialer-sync-agent; then
  echo "  OK: agente de sync activo en puerto 9999."
else
  echo "  ERROR: agente de sync no arrancó. Revisa: journalctl -u novadialer-sync-agent -n 50"
fi
asterisk -rx "sip show peers" || true

cat << EOF

============================================================
Listo. IP pública de este servidor: $(curl -fsS ifconfig.me 2>/dev/null || echo "desconocida, revisa en la consola del proveedor")

Pendiente (hazlo manualmente, ver docs/MIGRACION-DIGITALOCEAN-A-GRATIS.md):
  1. Abrir en el firewall del proveedor (Security List / NSG) + iptables local:
     - UDP 5060 (SIP), UDP 10000-20000 (RTP), TCP 9999 (sync agent), TCP 22 (SSH)
  2. Probar con un SIP device de prueba apuntando a esta IP ANTES de tocar DNS.
  3. Si callspoofing.org valida por IP, pedirles que añadan esta IP.
  4. Solo cuando todo funcione: cambiar DNS y ASTERISK_SYNC_URL en Railway a esta IP.
  5. NO borrar el droplet de Digital Ocean hasta confirmar 24-72h estable aquí.
============================================================
EOF
