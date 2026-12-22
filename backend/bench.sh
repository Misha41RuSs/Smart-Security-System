#!/bin/sh
# Run from the MacBook connected to the hotspot. Private material stays here.
set -eu
cd "$(dirname "$0")"
umask 077
ip=${1:-}
if [ -z "$ip" ]; then
    iface=$(route -n get default | awk '/interface:/{print $2; exit}')
    ip=$(ipconfig getifaddr "$iface")
fi
if ! printf '%s\n' "$ip" | awk -F. '
    NF != 4 { exit 1 }
    { for (i=1; i<=4; i++) if ($i !~ /^[0-9]+$/ || $i > 255) exit 1 }
    !($1 == 10 || ($1 == 172 && $2 >= 16 && $2 <= 31) || ($1 == 192 && $2 == 168)) {exit 1}
    END {if (NR != 1) exit 1}'; then
    echo "Expected a private IPv4 address of the MacBook" >&2
    exit 1
fi
mkdir -p .bench/leaf
if [ ! -f .bench/ca.pem ]; then
    if [ -f .bench/ca.key ]; then echo "Missing CA certificate, restore .bench/ca.pem" >&2; exit 1; fi
    cat > .bench/ca.cnf <<'EOF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = ca
[dn]
CN = VKR private bench CA
[ca]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
EOF
    openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 -config .bench/ca.cnf \
        -keyout .bench/ca.key -out .bench/ca.pem
fi
cat > .bench/server.ext <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid:always
subjectAltName=IP:$ip${LAB_SAN:-}
EOF
openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$ip" \
    -keyout .bench/new.key -out .bench/server.csr
openssl x509 -req -in .bench/server.csr -CA .bench/ca.pem -CAkey .bench/ca.key \
    -CAcreateserial -days 180 -sha256 -extfile .bench/server.ext -out .bench/new.pem
openssl verify -CAfile .bench/ca.pem .bench/new.pem
mv .bench/new.key .bench/leaf/server.key
mv .bench/new.pem .bench/leaf/server.pem
openssl x509 -in .bench/ca.pem -outform DER | openssl base64 -A > .bench/ca.b64
# Public trust anchor only. No account credentials or private keys.
mkdir -p .bench/iphone
printf '{"version":1,"role":"account","host":"%s","ca":"%s"}\n' "$ip" "$(cat .bench/ca.b64)" > .bench/iphone/account.tmp
mv .bench/iphone/account.tmp .bench/iphone/account.json
if [ ! -s .bench/db-password ]; then openssl rand -hex 24 > .bench/db-password; fi
export DB_PASSWORD="$(cat .bench/db-password)"
export BENCH_IP="$ip" BENCH_UID="$(id -u)" CLOUD_DOMAIN="$ip"
export REGISTRATION_ENABLED="${REGISTRATION_ENABLED:-false}"
if [ "${2:-}" = "--cert-only" ]; then exit 0; fi
# Keep the separate cloud .env out of this deployment.
touch .bench/compose.env
docker compose --env-file .bench/compose.env -f compose.bench.yml up -d --build --force-recreate backend
printf 'Bench: https://%s:8443\n' "$ip"
curl --retry 20 --retry-delay 3 --retry-connrefused --fail --cacert .bench/ca.pem "https://$ip:8443/api/health"
