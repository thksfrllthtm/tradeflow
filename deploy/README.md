# Развёртывание: Railway + Supabase + R2

| Что | Где | Файлы в репозитории |
|---|---|---|
| Сайт и API | Railway, один сервис | `railway.json`, `deploy/Dockerfile`, `deploy/entrypoint.sh` |
| База PostgreSQL | Supabase (Session pooler) | `backend/migrations` (применяются при запуске сервера) |
| Фото товаров, исходники «Маркировок» | Cloudflare R2 | — |
| Код, ежедневная проверка актов | GitHub, репозиторий `tradeflow` | `.github/workflows/legal-acts-check.yml` |

## Как устроено

- Railway собирает образ по `railway.json` → `deploy/Dockerfile`: сайт (Vite), сервер, `migrate`, `bootstrap-admin`.
  Сервер сам отдаёт собранный сайт (`STATIC_DIR=/app/public`), поэтому сайт и `/api` на одном домене, CORS не нужен.
- При каждом запуске `deploy/entrypoint.sh` применяет миграции, создаёт первого сотрудника (если заданы
  `BOOTSTRAP_ADMIN_*`) и запускает сервер. Сломанная миграция — сервер не запустится.
- Обновление — `git push` в `main`: Railway пересобирает и перезапускает сервис. Готовность — `/api/health`.
- Проверка актов: GitHub Actions каждый день вызывает сервер; секреты репозитория `BACKEND_URL` (адрес Railway,
  без `/` в конце) и `LEGAL_ACTS_CHECK_TOKEN`.

## Переменные Railway

Сервис → **Variables**. Полный список с пояснениями — `.env.example`. Ключевые:

| Переменная | Значение |
|---|---|
| `DATABASE_URL` | строка Supabase: **Connect → Session pooler** (не Direct и не Transaction), пароль вместо `[YOUR-PASSWORD]`, в конце `?sslmode=require` |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | все четыре или ни одной: задано частично — сервер не запустится |
| `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `TNVED_AI_*`, `CERAMICS_AI_*`, `TAVILY_API_KEY` | ключи и настройки ИИ |
| `NCT_API_KEY_<компания>` | ключи API Национального каталога по компаниям |
| `LEGAL_ACTS_CHECK_TOKEN` | тот же, что в секрете GitHub |
| `ALLOW_REGISTRATION` | `false` |
| `COOKIE_SECURE` | `true` |
| `GIN_MODE` | `release` |
| `GOMEMLIMIT` | `1500MiB` — потолок, к которому сборщик мусора Go отдаёт память (в образе то же значение) |
| `BACKGROUND_JOBS` | по умолчанию `true`. `false` — только для второго сервера на той же базе: без фоновых задач и без пометки ошибкой идущих подборов ИИ при его запуске |

`PORT` задаёт Railway сам.

## Первый администратор

Задайте `BOOTSTRAP_ADMIN_EMAIL` и `BOOTSTRAP_ADMIN_PASSWORD` (не короче 12 символов) на один запуск, дождитесь
в **Deploy Logs** `employee created: …` и удалите обе переменные. `Bootstrap employee not created (probably already
exists)` — нормально: такой сотрудник уже есть.

## Сотрудники и роли

Регистрация закрыта (`ALLOW_REGISTRATION=false`). Администратор заводит сотрудников, меняет им роль и пароль
и блокирует на странице **Сотрудники** (есть в меню только у администратора):

| Роль | Доступ |
|---|---|
| Администратор | всё: сметы всех сотрудников, изменение справочников, страница «Сотрудники» |
| Инвойсер | свои сметы; справочники — просмотр, в справочник ТН ВЭД можно добавить код без статуса «Проверено» |
| Переводчик | перевод Word-документов, справка на главной, утильсбор, сверка; сметы, керамика, база решений и справочник товаров закрыты |
| Брокер | как инвойсер, но без керамики и сверки с экспортной декларацией |
| Бухгалтер | «Получение NTIN» (без настроек НКТ) и справочники; сметы, керамика и сверка закрыты |
| Маркировщик | «Маркировки» (только свои файлы), справка на главной и «Коды ТН ВЭД»; остальное закрыто |

## Перенос базы из Supabase в Railway (по желанию)

Сейчас база в Supabase. Если понадобится перенести её в тот же проект Railway:

1. Railway → **Create** → **Template** → **pgvector-pg17** (образ `pgvector/pgvector:pg17`). Стандартный Postgres
   Railway не подходит: в нём нет pgvector (миграция 000042). После запуска: сервис базы → **Volumes** — том
   подключён к `/var/lib/postgresql/data`; **Variables** — есть `DATABASE_URL` и `DATABASE_PUBLIC_URL`.
   Запомните имя сервиса базы (например, `pgvector`).
2. Предупредите сотрудников, чтобы не работали: данные, внесённые в Supabase после переноса, потеряются.
3. У сервиса сайта сохраните старый `DATABASE_URL` (Supabase) и замените его на
   `${{pgvector.DATABASE_URL}}?sslmode=disable` — вместо `pgvector` имя сервиса базы. Внутренняя сеть Railway,
   без SSL: иначе migrate не подключится. В **Deploy Logs** дождитесь `Applying database migrations` …
   `backend listening on :…` — таблицы созданы, пока пустые.
4. В PowerShell из корня репозитория (нужен Docker; строки в одинарных кавычках):

   ```powershell
   docker run --rm -v "${PWD}\deploy:/s" `
     -e SRC='<старый DATABASE_URL: Supabase Session pooler>' `
     -e DST='<DATABASE_PUBLIC_URL из сервиса базы Railway>' `
     pgvector/pgvector:pg17 sh /s/copy-db.sh
   ```

   Скрипт сверяет версии схемы, очищает таблицы Railway, копирует данные и печатает число строк по каждой таблице
   в обеих базах. Должно закончиться словами `Готово: все таблицы совпадают`. Если есть `РАЗНИЦА` или ошибка —
   верните старый `DATABASE_URL` и пришлите вывод. Запускать повторно можно: таблицы очищаются заново.
5. Проверьте: вход (старые пароли), сметы с фото, курс НБРК, маркировки и загрузку большого Excel.
6. У сервиса базы **Settings → Networking** удалите публичный адрес (TCP Proxy): серверу он не нужен, а без него
   базу не видно из интернета. Проект Supabase — удалить после финальной выгрузки.

## Если что-то не работает

- Сборка упала — сервис → **Deployments** → **Build Logs**, пришлите последние строки.
- Сервер не запускается — **Deploy Logs**. `password authentication failed` / `no such host` /
  `network is unreachable` — неверный `DATABASE_URL`: нужна строка **Session pooler** с подставленным паролем
  и `?sslmode=require`. Ошибка `migrate` — пришлите вывод (применённые миграции не правят).
- Новый деплой не стал активным — не прошла проверка `/api/health` (300 с, `railway.json`); сайт продолжает
  работать на предыдущем деплое. Причина — в **Deploy Logs**.
