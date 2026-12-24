# Runs the factory unattended. Build context: the plugin's folder.
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl dnsutils git iproute2 ipset iptables jq make procps python3 tini \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    -o /usr/share/keyrings/githubcli.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*

ARG CLAUDE_CODE_VERSION=latest
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"

COPY . /opt/ai-factory
RUN chmod +x /opt/ai-factory/container/*.sh \
  && mkdir -p /work && chown node:node /work

ENV AI_FACTORY_CONTAINER=1 DISABLE_AUTOUPDATER=1
WORKDIR /work
# Starts as root to set the firewall, then runs everything as the user "node".
ENTRYPOINT ["tini", "--", "/opt/ai-factory/container/entrypoint.sh"]
CMD ["watch", "5"]
