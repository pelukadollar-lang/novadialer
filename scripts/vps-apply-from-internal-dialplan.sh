#!/usr/bin/env bash
# Ejecutar EN el VPS como root (donde corre Asterisk).
# Descarga el bloque [from-internal] COMPLETO desde GitHub main y lo inserta en extensions.conf.
#
#   curl -fsSL https://raw.githubusercontent.com/Notprivacy/NovaDialer-/main/scripts/vps-apply-from-internal-dialplan.sh | bash
#
# O: bash scripts/vps-apply-from-internal-dialplan.sh
# Requiere: python3, curl

set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/Notprivacy/NovaDialer-/main/docs/asterisk-from-internal-mystic-COMPLETO.conf"
EXT_CONF="${ASTERISK_EXTENSIONS:-/etc/asterisk/extensions.conf}"
FRAG="/tmp/novadialer-from-internal-fragment.conf"
BACKUP="${EXT_CONF}.bak.novadialer-$(date +%Y%m%d%H%M%S)"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Ejecuta como root: sudo bash $0"
  exit 1
fi

echo "[1/4] Descargando dialplan desde GitHub..."
curl -fsSL "$REPO_RAW" -o "$FRAG"

echo "[2/4] Copia de seguridad: $BACKUP"
cp -a "$EXT_CONF" "$BACKUP"

echo "[3/4] Fusionando [from-internal] en $EXT_CONF"
python3 << PY
import re
import sys

path = "${EXT_CONF}"
frag_path = "${FRAG}"

with open(frag_path, "r", encoding="utf-8", errors="replace") as f:
    new_block = f.read().strip()

with open(path, "r", encoding="utf-8", errors="replace") as f:
    content = f.read()

pat = r"\[from-internal\][\s\S]*?(?=\n\[|\Z)"
if not re.search(pat, content):
    print("ERROR: no hay bloque [from-internal] en", path, file=sys.stderr)
    sys.exit(1)

new_content = re.sub(pat, new_block, content, count=1)
with open(path, "w", encoding="utf-8", newline="\n") as f:
    f.write(new_content)
print("OK: bloque [from-internal] sustituido.")
PY

echo "[4/4] dialplan reload"
asterisk -rx "dialplan reload"

echo "Listo. Backup: $BACKUP"
echo "Prueba una llamada desde MicroSIP."
