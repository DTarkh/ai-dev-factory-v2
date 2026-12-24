#!/bin/bash
# Lets the container reach only the hosts it needs. `init` blocks everything else;
# `refresh` looks the hosts up again, because their addresses change. Run as root.
set -euo pipefail

HOSTS="api.anthropic.com platform.claude.com claude.ai registry.npmjs.org \
github.com api.github.com codeload.github.com uploads.github.com \
objects.githubusercontent.com raw.githubusercontent.com \
results-receiver.actions.githubusercontent.com ${FACTORY_ALLOW:-}"

allow_hosts() {
  local host ip
  for host in $HOSTS; do
    for ip in $(dig +short +time=3 +tries=2 A "$host" | grep -E '^[0-9.]+$' || true); do
      ipset add -exist allowed "$ip"
    done
  done
}

if [ "${1:-}" = refresh ]; then
  allow_hosts
  exit 0
fi

ipset create -exist allowed hash:net
ipset flush allowed
allow_hosts
# GitHub publishes its address ranges.
curl -fsS --max-time 20 https://api.github.com/meta \
  | jq -r '(.web + .api + .git)[] | select(contains(":") | not)' \
  | while read -r range; do ipset add -exist allowed "$range"; done

# Only the OUTPUT chain of the filter table: Docker's own DNS rules are in the nat table.
iptables -F OUTPUT
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -m state --state ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -p tcp -m multiport --dports 443,22 -m set --match-set allowed dst -j ACCEPT
iptables -A OUTPUT -j REJECT --reject-with icmp-admin-prohibited
iptables -P OUTPUT DROP
iptables -P FORWARD DROP
ip6tables -P OUTPUT DROP 2>/dev/null || true

# Prove it before anything else runs.
if curl -s --max-time 5 -o /dev/null https://example.com; then
  echo "firewall: example.com is reachable, stopping" >&2
  exit 1
fi
if ! curl -s --max-time 10 -o /dev/null https://api.github.com/zen; then
  echo "firewall: api.github.com is not reachable, stopping" >&2
  exit 1
fi
echo "firewall: on"
