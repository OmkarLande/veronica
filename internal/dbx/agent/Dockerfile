FROM node:22-alpine
WORKDIR /agent
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY agent.js ./
USER node
ENTRYPOINT ["node", "/agent/agent.js"]
