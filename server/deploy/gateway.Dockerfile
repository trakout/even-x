FROM node:22-bookworm-slim AS vite-build
WORKDIR /src
COPY --from=frontend /package.json /package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=frontend /index.html /tsconfig.json ./
COPY --from=frontend /src/ ./src/
RUN npm run build

FROM nginx:stable-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=vite-build /src/dist/ /usr/share/nginx/html/
