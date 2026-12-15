FROM node:22-alpine

WORKDIR /app

# Install production dependencies only (excludes electron, electron-builder, sharp)
COPY package*.json ./
RUN npm ci --omit=dev

# Copy server, database, services, and static frontend
COPY server.js ./
COPY database/ ./database/
COPY services/ ./services/
COPY public/ ./public/

# Exclude any local SQLite / secret config files if present in build context
RUN rm -f database/stock.db* database/db-config.json

ENV NODE_ENV=production
ENV CLOUD_HOST=true
ENV DB_MODE=online
ENV DB_POOL_MAX=6
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["node", "server.js"]
