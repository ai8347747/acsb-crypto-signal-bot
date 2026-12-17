FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --legacy-peer-deps

COPY . .

RUN npm run build && mkdir -p /app/data /app/logs

ENV NODE_ENV=production
ENV PORT=3000
ENV SCANNER_HEALTH_PORT=3002

EXPOSE 3000 3002

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3002/healthz || wget -qO- http://127.0.0.1:3000/api/healthz || exit 1

CMD ["npx", "tsx", "worker/scannerMain.ts"]
