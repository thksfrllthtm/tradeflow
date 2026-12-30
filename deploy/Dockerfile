# Образ для Railway: backend, миграции, команда создания сотрудника и собранный сайт.
# Сервер отдаёт сайт сам (STATIC_DIR), поэтому сайт и /api — на одном домене.
# Собирается из корня репозитория (см. railway.json). Локальный docker-compose его не использует.

# 1. Сборка сайта
FROM node:20-alpine AS frontend
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# 2. Сборка API и команды создания сотрудника
FROM golang:1.26-alpine AS backend
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -o /out/server ./cmd/server && CGO_ENABLED=0 go build -o /out/bootstrap-admin ./cmd/bootstrap-admin

# 3. Та же версия migrate, что и в docker-compose.yml
FROM migrate/migrate:v4.18.3 AS migrate

# 4. Итоговый образ
FROM alpine:3.21
# LibreOffice превращает спецификацию партии перчаток из Word в PDF; шрифты — замена Times New Roman и китайский.
RUN apk add --no-cache su-exec ca-certificates tzdata libreoffice-writer ttf-liberation font-wqy-zenhei && addgroup -S app && adduser -S app -G app
# Настоящий Times New Roman, как в спецификациях из Word: шрифты Microsoft скачиваются с SourceForge при сборке слоя.
# Сайт недоступен — сборка падает, а не молча возвращается к замене (Liberation). Отдельный слой: LibreOffice не переставляется.
RUN apk add --no-cache msttcorefonts-installer && update-ms-fonts && fc-cache -f
WORKDIR /app
COPY --from=backend /out/server /out/bootstrap-admin /app/
COPY --from=migrate /usr/local/bin/migrate /usr/local/bin/migrate
COPY --from=frontend /src/dist /app/public
COPY backend/migrations /app/migrations
COPY --chmod=755 deploy/entrypoint.sh /app/entrypoint.sh
ENV STATIC_DIR=/app/public
ENV GIN_MODE=release
# Railway: память оплачивается по факту. Разбор XLSX с фото держит сотни МБ; с потолком сборщик мусора Go
# отдаёт память раньше, чем процесс до него дорастёт.
ENV GOMEMLIMIT=1500MiB
EXPOSE 8080
ENTRYPOINT ["/app/entrypoint.sh"]
