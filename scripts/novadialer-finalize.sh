#!/bin/bash
# Copiar a /usr/local/bin/novadialer-finalize.sh en el VPS:
#   sudo cp scripts/novadialer-finalize.sh /usr/local/bin/novadialer-finalize.sh
#   sudo chmod 755 /usr/local/bin/novadialer-finalize.sh
# Mismo SECRET que authorize y NOVADIALER_BILLING_SECRET en Railway.
#
# Args: $1 call_id $2 sip_username $3 destination $4 disposition $5 billsec
# Log siempre en /tmp (no depende de permisos de /var/log).

set +e

SECRET="${NOVADIALER_BILLING_SECRET:-PON_EL_MISMO_SECRETO_QUE_RAILWAY}"
BASE_URL="${NOVADIALER_API_BASE:-https://www.novadialer.us}"
LOG="${NOVADIALER_FINALIZE_LOG:-/tmp/novadialer-finalize.log}"

CALL_ID="${1:-}"
SIP_USER="${2:-}"
DEST="${3:-}"
DISP="${4:-UNKNOWN}"
BILLSEC_RAW="${5:-0}"
BILLSEC_NUM=$(echo "${BILLSEC_RAW}" | tr -cd '0-9')
[ -z "${BILLSEC_NUM}" ] && BILLSEC_NUM=0

TS="$(date -Iseconds 2>/dev/null || date)"
BODY="{\"call_id\":\"${CALL_ID}\",\"sip_username\":\"${SIP_USER}\",\"destination\":\"${DEST}\",\"disposition\":\"${DISP}\",\"billsec\":${BILLSEC_NUM}}"
OUT="$(mktemp /tmp/novadialer-fin.XXXXXX 2>/dev/null || echo /tmp/novadialer-fin.out)"
ERR="$(mktemp /tmp/novadialer-fin-err.XXXXXX 2>/dev/null || echo /tmp/novadialer-fin-err.out)"

# Reintentos: red intermitente / TLS handshake / Railway cold — sin duplicar cargo (API idempotente por call_id).
RETRIES="${NOVADIALER_FINALIZE_RETRIES:-3}"
SLEEP_SEC="${NOVADIALER_FINALIZE_RETRY_SLEEP:-2}"
HTTP_CODE="000"
attempt=1
while [ "${attempt}" -le "${RETRIES}" ]; do
  HTTP_CODE=$(/usr/bin/curl -4 -sS --connect-timeout 15 --max-time 45 -o "${OUT}" -w "%{http_code}" -X POST "${BASE_URL}/api/asterisk-billing/finalize" \
    -H "Content-Type: application/json" \
    -H "X-NovaDialer-Secret: ${SECRET}" \
    -d "${BODY}" 2>"${ERR}" || echo "000")
  # 200 OK; 4xx salvo 429 no reintentar (secreto / validación)
  if [ "${HTTP_CODE}" = "200" ]; then
    break
  fi
  if [ "${HTTP_CODE}" = "401" ] || [ "${HTTP_CODE}" = "400" ] || [ "${HTTP_CODE}" = "404" ]; then
    break
  fi
  if [ "${attempt}" -lt "${RETRIES}" ]; then
    sleep "${SLEEP_SEC}" 2>/dev/null || sleep 2
  fi
  attempt=$((attempt + 1))
done

{
  echo "${TS} finalize call_id=${CALL_ID} billsec=${BILLSEC_NUM} disp=${DISP} http=${HTTP_CODE} attempt=${attempt}/${RETRIES}"
  echo "  body=$(tr -d '\r\n' < "${OUT}" 2>/dev/null | head -c 400)"
  if [ -s "${ERR}" ]; then echo "  curl_err=$(head -c 300 "${ERR}")"; fi
} >> "${LOG}" 2>/dev/null || true

rm -f "${OUT}" "${ERR}" 2>/dev/null || true
exit 0
