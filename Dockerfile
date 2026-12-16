FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js service-worker.js ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production AIRCHORD_DATA_DIR=/data
WORKDIR /app
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node src/demo.js ./src/demo.js
VOLUME ["/data"]
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
