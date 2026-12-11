FROM node:22-alpine AS plugin-build

WORKDIR /app/plugin
COPY plugin/package.json plugin/package-lock.json ./
RUN npm ci
COPY plugin ./
RUN npm run build

FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY --from=plugin-build /app/plugin/dist ./plugin/dist

ENV NODE_ENV=production
EXPOSE 3100

CMD ["node", "src/cli.js", "watch"]
