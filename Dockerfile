FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends gdal-bin python3 python3-gdal libeccodes-tools \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node . .
RUN mkdir -p /data/runs && chown -R node:node /app /data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    JUMPSTER_RUNS_DIR=/data/runs
EXPOSE 8080
USER node
CMD ["npm", "start"]
