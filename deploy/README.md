# Railway: переезд (всё в одном проекте)

Один сервис Railway отдаёт и сайт, и `/api` (образ `deploy/render/Dockerfile`, настройки — `railway.json`),
база — PostgreSQL 17 с pgvector в том же проекте, фото остаются в Cloudflare R2. Обновление — `git push` в `main`.
Пока не переключились, Render + Vercel + Supabase работают как раньше (разделы ниже).

## Переходный период: Railway на базе Supabase

Пока проверяем, Railway работает с той же базой Supabase и тем же R2, что и Render (раздел 1 и шаг 3 не нужны):
в переменных Railway — `DATABASE_URL` из Render и `BACKGROUND_JOBS=false`. С этим флагом второй сервер не запускает
фоновые задачи и не помечает ошибкой идущие подборы при своём перезапуске. Когда сотрудники перешли на Railway:
**Render → Suspend**, в Railway удалить `BACKGROUND_JOBS` (фоновые задачи переходят на Railway), GitHub-секрет
`BACKEND_URL` — адрес Railway. Перенос базы в Railway (разделы 1 и 3) — отдельно, если понадобится.

## 1. База

1. Railway → **New Project** → **Deploy a Template** → найдите **pgvector-pg17** (образ `pgvector/pgvector:pg17`).
   Стандартный Postgres Railway не подходит: в нём нет pgvector (миграция 000042).
2. После запуска: сервис базы → **Volumes** — том подключён к `/var/lib/postgresql/data`; **Variables** — есть
   `DATABASE_URL` и `DATABASE_PUBLIC_URL`. Запомните имя сервиса базы (например, `pgvector`).

## 2. Сервер и сайт

1. В том же проекте **Create → GitHub Repo** → репозиторий `tradeflow`, ветка `main`. Railway сам возьмёт `railway.json`.
2. Сервис → **Variables → Raw Editor**: вставьте все переменные из Render (**Render → tradeflow → Environment**),
   **кроме** `DATABASE_URL`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` (сотрудники придут из старой базы), и добавьте:

   | Переменная | Значение |
   |---|---|
   | `DATABASE_URL` | `${{pgvector.DATABASE_URL}}?sslmode=disable` — вместо `pgvector` имя сервиса базы. Внутренняя сеть Railway, без SSL: иначе migrate не подключится |
   | `GOMEMLIMIT` | `1500MiB` — на Railway памяти больше, чем 512 МБ Render |

   `PORT` задаёт Railway сам.
3. **Settings → Networking → Generate Domain** — адрес вида `https://tradeflow-production.up.railway.app`.
4. **Deployments → Logs**: `Applying database migrations` … `backend listening on :…`. Таблицы созданы, пока пустые.

## 3. Перенос данных и переключение

Займёт ~15 минут; данные, внесённые в старую базу после переноса, потеряются, поэтому:

1. Предупредите сотрудников, чтобы не работали, затем **Render → tradeflow → Settings → Suspend** — старый сайт больше
   ничего не запишет в Supabase.
2. В PowerShell из корня репозитория (нужен Docker; строки в одинарных кавычках):

   ```powershell
   docker run --rm -v "${PWD}\deploy\railway:/s" `
     -e SRC='<DATABASE_URL из Render: Supabase Session pooler>' `
     -e DST='<DATABASE_PUBLIC_URL из сервиса базы Railway>' `
     pgvector/pgvector:pg17 sh /s/copy-db.sh
   ```

   Скрипт сверяет версии схемы, очищает таблицы Railway, копирует данные и печатает число строк по каждой таблице
   в обеих базах. Должно закончиться словами `Готово: все таблицы совпадают`. Если есть `РАЗНИЦА` или ошибка —
   не переключайтесь: верните Render (**Resume**) и пришлите вывод. Запускать повторно можно: таблицы очищаются заново.
3. Проверьте на адресе Railway: вход (старые пароли), сметы с фото, курс НБРК, маркировки и загрузку большого Excel.
4. Разошлите сотрудникам новый адрес. GitHub → **Settings → Secrets → Actions** → `BACKEND_URL` = адрес Railway
   (проверка актов). У сервиса базы **Settings → Networking** удалите публичный адрес (TCP Proxy): серверу он
   не нужен, а без него базу не видно из интернета.
5. Через неделю без проблем: удалить сервис Render и проект Vercel, проект Supabase — после финальной выгрузки.

# Развёртывание: Vercel + Render + Supabase (бесплатно)

| Что | Где | Файлы в репозитории |
|---|---|---|
| Сайт (frontend) | Vercel | `frontend/vercel.json` |
| API (backend) | Render | `render.yaml`, `deploy/render/Dockerfile`, `deploy/render/entrypoint.sh` |
| База PostgreSQL | Supabase Database | `backend/migrations` (применяет Render при запуске) |
| Код | GitHub, репозиторий `tradeflow` | — |

Браузер работает только с адресом Vercel. Запросы `/api/*` Vercel пересылает на Render
(`rewrites` в `frontend/vercel.json`), поэтому cookie сессии остаётся на домене сайта и CORS не нужен.
Render при каждом запуске применяет миграции и создаёт первого сотрудника.

## 1. Supabase

1. Зарегистрируйтесь на <https://supabase.com> (удобно через GitHub), **New project**:
   имя `tradeflow`, регион **Central EU (Frankfurt)**, придумайте пароль базы и сохраните его.
   Если форма спрашивает про Data API — выберите вариант **только строка подключения** (Data API не нужен).
2. Строка подключения: кнопка **Connect** вверху проекта → **Session pooler** (не Direct и не Transaction:
   у Render нет IPv6, а Transaction pooler не поддерживает нужные приложению запросы). Скопируйте строку вида
   `postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-….pooler.supabase.com:5432/postgres`,
   подставьте пароль вместо `[YOUR-PASSWORD]` и допишите в конец `?sslmode=require`.

## 2. Render (API)

Если сервис `tradeflow` уже есть: **Render → tradeflow → Environment**, задайте переменные и сохраните:

| Переменная | Значение |
|---|---|
| `DATABASE_URL` | строка из шага 1.2 |
| `GIN_MODE` | `release` |
| `DEEPSEEK_API_KEY` | ключ DeepSeek (platform.deepseek.com): «Подобрать с ИИ», керамика и ИИ-агент подбора кода ТН ВЭД; без него эти функции недоступны (цены подбираются только математикой) |
| `TNVED_AI_DAILY_LIMIT` | запусков ИИ-агента на сотрудника в сутки (в `render.yaml` — 100) |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | как были (пароль не короче 12 символов) |

Необязательные переменные (`TNVED_AI_*`, `CERAMICS_AI_*`, `ANTHROPIC_API_KEY`) описаны в `.env.example`.
Переменные, которых код не читает (`STATIC_DIR`, `SUPABASE_*`, `AI_PROVIDER`, `GEMINI_*`), если они остались
в Render, можно удалить.

Новый сервис: **New → Blueprint** → репозиторий `tradeflow`, ветка `main` — Render прочитает `render.yaml`
и спросит те же значения.

В **Logs** успешный запуск выглядит так:

```text
Applying database migrations
…
30/u rename_gloves_copy_estimates …
employee created: you@example.com (id=1)
backend listening on :10000
```

Адрес сервиса (вверху страницы, вида `https://tradeflow.onrender.com`) должен совпадать с адресом
в `frontend/vercel.json`. Если отличается — исправьте его там и сделайте `git push`.

## 3. Vercel (сайт)

1. Зарегистрируйтесь на <https://vercel.com> через GitHub.
2. **Add New → Project** → импортируйте репозиторий `tradeflow`.
3. **Root Directory** → `frontend`. Остальное Vercel возьмёт из `frontend/vercel.json`. **Deploy**.
4. Откройте адрес проекта (вида `https://tradeflow.vercel.app`) и войдите.

## 4. Проверить после развёртывания

- Вход, открытие сметы, фото товаров в строках сметы, курс НБРК на главной.
- **Загрузка большого XLSX (10+ МБ) и сохранение сметы товаров с фото.** Запросы к API идут через Vercel;
  если на больших запросах появится ошибка `413`, пришлите её — тогда загрузку нужно будет направить в обход Vercel.

## Как пользоваться дальше

- **Обновление** — `git push` в `main`: Vercel и Render пересоберут каждый свою часть.
- **Сотрудники и роли.** Регистрация закрыта (`ALLOW_REGISTRATION=false`). Администратор заводит сотрудников,
  меняет им роль и пароль и блокирует на странице **Сотрудники** (есть в меню только у администратора):

  | Роль | Доступ |
  |---|---|
  | Администратор | всё: сметы всех сотрудников, изменение справочников, страница «Сотрудники» |
  | Инвойсер | свои сметы; справочники — просмотр, в справочник ТН ВЭД можно добавить код без статуса «Проверено» |
  | Переводчик | перевод Word-документов, справка на главной, утильсбор, сверка; сметы, керамика, база решений и справочник товаров закрыты |

  Сотрудник из `BOOTSTRAP_ADMIN_EMAIL`/`BOOTSTRAP_ADMIN_PASSWORD` создаётся администратором — это запасной вход,
  если доступ ко всем администраторам потерян. `Bootstrap employee not created (probably already exists)` в логах — нормально.

## Ограничения бесплатных тарифов

- Render **засыпает через 15 минут** без запросов; первое открытие после этого — около минуты
  (Vercel ждёт ответа до 2 минут).
- Supabase приостанавливает бесплатный проект после **недели без запросов** — его включают кнопкой
  **Restore** в панели Supabase. Лимит базы — 500 МБ.

## Если что-то не работает

- `password authentication failed` / `no such host` / `network is unreachable` в логах Render — неверный
  `DATABASE_URL`: нужна строка **Session pooler** с подставленным паролем.
- Сайт открывается, но вход не работает / `404` на `/api/...` — адрес Render в `frontend/vercel.json`
  не совпадает с настоящим.
- Сборка упала — откройте **Logs → Build** (Render) или **Deployments** (Vercel), пришлите последние строки.
