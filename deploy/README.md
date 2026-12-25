# Развёртывание: Railway + Supabase + R2

| Что | Где | Файлы в репозитории |
|---|---|---|
| Сайт и API | Railway, один сервис | `railway.json`, `deploy/Dockerfile`, `deploy/entrypoint.sh` |
| База PostgreSQL | Supabase (Session pooler) | `backend/migrations` (применяются при запуске сервера) |
| Фото товаров, исходники «Маркировок» | Cloudflare R2 | — |
| Код, ежедневная проверка актов | GitHub, репозиторий `tradeflow` | `.github/workflows/legal-acts-check.yml` |
| Ежедневная резервная копия базы | GitHub Actions → R2, папка `backups/` | `.github/workflows/db-backup.yml` |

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
| `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `TAVILY_API_KEY` | ключи сервисов: Claude, DeepSeek, Gemini (фото), поиск в интернете |
| `TNVED_AI_*` | модели агента: основная, фото, тень, уровень размышлений, бюджет тени. Цены токенов задавать не нужно — они в коде |
| `NCT_API_KEY_<компания>` | ключи API Национального каталога по компаниям |
| `LEGAL_ACTS_CHECK_TOKEN` | тот же, что в секрете GitHub |
| `ALLOW_REGISTRATION` | `false` |
| `COOKIE_SECURE` | `true` |
| `GOMEMLIMIT` | `1500MiB` — потолок, к которому сборщик мусора Go отдаёт память (в образе то же значение) |
| `BACKGROUND_JOBS` | по умолчанию `true`. `false` — только для второго сервера на той же базе: без фоновых задач и без пометки ошибкой идущих подборов ИИ при его запуске |

`PORT` задаёт Railway сам, `GIN_MODE=release` и `STATIC_DIR` заданы в образе.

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
| Импортер | «Маркировки» (свои заказы и заказы клиентов на модерации), справка на главной и «Коды ТН ВЭД»; остальное закрыто |
| Модератор | как инвойсер, плюс «Маркировки» (только свои файлы, без правила и решений маркировок) |
| Клиент | только «Маркировки»: свои заказы без столбцов правила, отправка на модерацию импортеру |

## Перенос базы из Supabase в Railway (по желанию)

Сейчас база в Supabase. Если понадобится перенести её в тот же проект Railway:

1. Railway → **Create** → **Template** → **pgvector-pg17** (образ `pgvector/pgvector:pg17`). Стандартный Postgres
   Railway не подходит: в нём нет pgvector (миграция 000042). После запуска: сервис базы → **Volumes** — том
   подключён к `/var/lib/postgresql/data`; **Variables** — есть `DATABASE_URL` и `DATABASE_PUBLIC_URL`.
   Запомните имя сервиса базы (например, `pgvector`).
2. **Шифрование.** Шаблон запускает PostgreSQL без SSL, а копирование и ночная выгрузка идут через публичный адрес.
   Сервис базы → **Settings → Deploy → Custom Start Command**:

   ```sh
   sh -c 'openssl req -new -x509 -days 3650 -nodes -subj /CN=db -keyout /tmp/db.key -out /tmp/db.crt && chown postgres /tmp/db.key /tmp/db.crt && chmod 600 /tmp/db.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/db.crt -c ssl_key_file=/tmp/db.key'
   ```

   Сертификат создаётся при каждом запуске; внутренняя сеть Railway по-прежнему работает без SSL (`sslmode=disable`).
3. **Таблицы** (сайт не трогается, можно заранее). В PowerShell из корня репозитория, адрес — `DATABASE_PUBLIC_URL`
   с `?sslmode=require` в конце:

   ```powershell
   docker run --rm -v "${PWD}\backend\migrations:/m" migrate/migrate:v4.18.3 `
     -path=/m -database '<DATABASE_PUBLIC_URL>?sslmode=require' up
   ```

4. **Пробный перенос** (сайт не трогается, можно заранее и сколько угодно раз):

   ```powershell
   docker run --rm -v "${PWD}\deploy:/s" `
     -e SRC='<DATABASE_URL сайта: Supabase Session pooler>' `
     -e DST='<DATABASE_PUBLIC_URL>?sslmode=require' `
     pgvector/pgvector:pg17 sh /s/copy-db.sh
   ```

   Скрипт сверяет версии схемы, очищает таблицы Railway, копирует данные и печатает число строк по каждой таблице
   в обеих базах. Должно закончиться словами `Готово: все таблицы совпадают`.
5. **Переключение** (~15 минут без работы): сотрудники не работают → та же команда переноса ещё раз (свежие данные)
   → у сервиса сайта сохранить старый `DATABASE_URL` и заменить на `${{pgvector.DATABASE_URL}}?sslmode=disable`
   (вместо `pgvector` — имя сервиса базы) → **Deploy**. Если `РАЗНИЦА`, ошибка или сайт не работает — вернуть
   старый `DATABASE_URL`: Supabase не менялся. Проверить вход (старые пароли и сессии), сметы с фото, курс НБРК,
   маркировки, загрузку большого Excel.
6. Публичный адрес базы (TCP Proxy, **Settings → Networking**) **не удаляйте**: через него идёт ежедневная
   резервная копия (ниже). Пароль базы длинный, адрес знают только Railway и секреты GitHub. Проект Supabase —
   удалить после финальной выгрузки.

## Резервные копии базы

Каждую ночь (02:41 по Казахстану) GitHub Actions выгружает базу Railway (`pg_dump`, формат custom) и кладёт файл
`tradeflow-ГГГГ-ММ-ДД.dump` в бакет R2 фото, папка `backups/` — `.github/workflows/db-backup.yml`. Сборка мусора
фото эту папку не трогает. Резервным копиям Railway не доверяем: на Hobby они могут быть недоступны и лежат рядом
с тем же томом.

1. GitHub → репозиторий → **Settings → Secrets and variables → Actions** → **New repository secret**, пять секретов:

   | Секрет | Значение |
   |---|---|
   | `BACKUP_DATABASE_URL` | `DATABASE_PUBLIC_URL` из сервиса базы Railway |
   | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | те же, что в переменных Railway |

2. Cloudflare → **R2** → бакет → **Settings → Object lifecycle rules** → **Add rule**: prefix `backups/`,
   удалять объекты через 30 дней. Без правила копии копятся бесконечно.
3. Проверка и ручной запуск: GitHub → **Actions** → **Резервная копия базы** → **Run workflow**. В конце лога —
   `Загружено: backups/tradeflow-….dump, <размер>`.

Восстановление. **Затирает текущие данные базы** — перед этим выгрузите текущее состояние вручную (Run workflow),
чтобы было куда откатиться, и предупредите сотрудников.

1. Cloudflare → **R2** → бакет → `backups/` → скачайте нужный файл.
2. В PowerShell в папке с файлом (нужен Docker; строку — в одинарных кавычках):

   ```powershell
   docker run --rm -v "${PWD}:/b" -e DST='<DATABASE_PUBLIC_URL>' pgvector/pgvector:pg17 `
     sh -c 'pg_restore --clean --if-exists --no-owner --no-privileges -d "$DST" /b/tradeflow-ГГГГ-ММ-ДД.dump'
   ```

3. Перезапустите сервис сайта (**Deployments** → **Restart**) и проверьте вход и сметы.

## Если что-то не работает

- Сборка упала — сервис → **Deployments** → **Build Logs**, пришлите последние строки.
- Сервер не запускается — **Deploy Logs**. `password authentication failed` / `no such host` /
  `network is unreachable` — неверный `DATABASE_URL`: нужна строка **Session pooler** с подставленным паролем
  и `?sslmode=require`. Ошибка `migrate` — пришлите вывод (применённые миграции не правят).
- Новый деплой не стал активным — не прошла проверка `/api/health` (300 с, `railway.json`); сайт продолжает
  работать на предыдущем деплое. Причина — в **Deploy Logs**.
