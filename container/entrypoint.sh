#!/bin/bash
# As root: the firewall. Then, as the user "node" and without any capability: the runner.
set -euo pipefail

/opt/ai-factory/container/firewall.sh init
while sleep 300; do /opt/ai-factory/container/firewall.sh refresh || true; done &

chown node:node /work /home/node
drop=(setpriv --reuid node --regid node --init-groups --bounding-set=-all --inh-caps=-all --no-new-privs
  env HOME=/home/node USER=node)

"${drop[@]}" node /opt/ai-factory/container/prepare.mjs
cd /work/repo
case "${1:-watch}" in
  once | watch) exec "${drop[@]}" node /opt/ai-factory/runner/run.mjs "$@" ;;
  *) exec "${drop[@]}" "$@" ;;
esac
