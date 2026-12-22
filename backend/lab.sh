#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
action=${1:-status}
if [ "$action" = init ]; then
    LAB_SAN=',DNS:cloud,DNS:local,DNS:broker' sh bench.sh "${2:-}" --cert-only
    python3 lab/setup.py
    exit
fi
test -s .bench/lab.env || { echo 'Run sh lab.sh init [IP] first'; exit 1; }
case "$action" in
  panel)
    mkdir -p .bench/panel
    python3 - <<'PY'
from pathlib import Path
import json
base=Path('.bench')
cfg=json.loads((base/'lab.json').read_text())
out=base/'panel'
(out/'ca.pem').write_bytes((base/'ca.pem').read_bytes())
(out/'lab.json').write_text(json.dumps({k:cfg[k] for k in ('host','admin')}))
print('Private dashboard directory:', out.resolve())
PY
    ;;
  plain) docker compose --env-file .bench/lab.env -f compose.lab.yml -f compose.plain.yml --profile mqtt --profile plain up -d --build --force-recreate ;;
  up) shift; docker compose --env-file .bench/lab.env -f compose.lab.yml "$@" up -d --build --force-recreate ;;
  down) docker compose --env-file .bench/lab.env -f compose.lab.yml --profile mqtt --profile plain down ;;
  *) python3 lab/control.py "$@" ;;
esac
