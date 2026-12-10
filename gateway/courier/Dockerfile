FROM node:20-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY lib.mjs courier.mjs ./
# The shared data volume inherits this owner on first creation, so the courier can make its own folders.
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "courier.mjs"]
