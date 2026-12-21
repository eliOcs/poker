# syntax=docker/dockerfile:1

FROM node:26.15.1-alpine
WORKDIR /app

RUN addgroup -g 1001 -S nodejs && adduser -S nodejs -u 1001 -G nodejs

COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts

RUN mkdir -p /app/data && chown nodejs:nodejs /app/data
VOLUME /app/data

USER nodejs
COPY --chown=nodejs:nodejs src ./src

ENV PORT=3000 DOMAIN=localhost
EXPOSE 3000

CMD ["node", "src/backend"]
