#!/bin/sh
# Перенос данных из Supabase (SRC) в базу Railway (DST). Таблицы в Railway уже созданы миграциями при первом
# запуске сервера, поэтому копируются только данные схемы public; в конце — сверка числа строк по каждой таблице.
# Запуск — deploy/README.md, раздел «Перенос базы из Supabase в Railway».
set -eu

v1=$(psql "$SRC" -Atc "SELECT version FROM schema_migrations")
v2=$(psql "$DST" -Atc "SELECT version FROM schema_migrations")
if [ "$v1" != "$v2" ]; then
  echo "Версии схемы разные: Supabase $v1, Railway $v2. Сначала дождитесь запуска сервера на Railway." >&2
  exit 1
fi

tables="SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY 1"

echo "Очищаю таблицы в Railway"
psql "$DST" -v ON_ERROR_STOP=1 -Atc "SELECT 'TRUNCATE ' || string_agg(format('%I', tablename), ', ') || ' RESTART IDENTITY CASCADE' FROM ($tables) t" |
  psql "$DST" -v ON_ERROR_STOP=1 -q

echo "Копирую данные (может занять несколько минут)"
pg_dump "$SRC" --data-only --schema=public --exclude-table=public.schema_migrations --disable-triggers --no-owner --no-privileges |
  psql "$DST" -v ON_ERROR_STOP=1 -q -o /dev/null --single-transaction

echo "Сверяю число строк: таблица, Supabase, Railway"
diff=0
for t in $(psql "$DST" -Atc "$tables"); do
  a=$(psql "$SRC" -Atc "SELECT count(*) FROM public.\"$t\"")
  b=$(psql "$DST" -Atc "SELECT count(*) FROM public.\"$t\"")
  if [ "$a" = "$b" ]; then echo "  $t $a $b"; else echo "  $t $a $b  <-- РАЗНИЦА"; diff=1; fi
done
[ "$diff" = 0 ] && echo "Готово: все таблицы совпадают" || { echo "Есть разница, не переключайтесь" >&2; exit 1; }
