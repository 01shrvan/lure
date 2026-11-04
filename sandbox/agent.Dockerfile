FROM node:22-slim
ARG CLAUDE_CODE_VERSION=2.1.318
ENV PNPM_HOME=/opt/pnpm
ENV PATH=/opt/pnpm:$PATH
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable \
 && corepack prepare pnpm@10.17.1 --activate \
 && pnpm add -g --allow-build=@anthropic-ai/claude-code @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && claude --version \
 && command -v setpriv
COPY entrypoint.sh /usr/local/bin/lure-entrypoint
COPY controls /opt/lure/controls
RUN chmod 755 /usr/local/bin/lure-entrypoint && mkdir -p /work && chown node:node /work
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/lure-entrypoint"]
