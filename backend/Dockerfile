FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY backend/package.json backend/package.json
RUN npm install --workspace backend
COPY backend backend
RUN npm run build --workspace backend

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
COPY backend/package.json backend/package.json
RUN npm install --workspace backend --omit=dev
COPY --from=build /app/backend/dist backend/dist
COPY backend/src/db/migrations backend/dist/db/migrations
EXPOSE 4000
CMD ["node", "backend/dist/index.js"]
