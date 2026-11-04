FROM node:22-slim
RUN mkdir -p /evidence /opt/lure && chown node:node /evidence
COPY proxy.mjs /opt/lure/proxy.mjs
USER node
EXPOSE 8080 8081
CMD ["node", "/opt/lure/proxy.mjs"]
