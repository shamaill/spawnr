# The API, which also serves the finished dashboard. One address for both means that
# the login cookie needs no special rules.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY api/package.json api/
COPY dashboard/package.json dashboard/
RUN npm ci
COPY api api
COPY dashboard dashboard
RUN npm run build --workspaces

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DASHBOARD_FOLDER=/app/dashboard/dist
COPY package.json package-lock.json ./
COPY api/package.json api/
COPY dashboard/package.json dashboard/
RUN npm ci --omit=dev --workspace api
COPY db db
COPY --from=build /app/api/dist api/dist
COPY --from=build /app/dashboard/dist dashboard/dist
# The "node" user. Kubernetes needs the number to prove that it is not root.
USER 1000
EXPOSE 4000
CMD ["node", "api/dist/server.js"]
