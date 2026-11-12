# Инвентаризация интерфейса TradeFlow (frontend)

Снимок рабочей копии от 2026-11-12, включая незакоммиченные изменения (НКТ, DropZone и др.). Код не менялся. Все цифры и hex взяты из исходников без округления. Высоты, у которых в CSS нет явного `height`, посчитаны как padding + line-height + рамка. Базовый каталог путей указан в начале каждого раздела: `frontend/` или `frontend/src/`.

**Содержание:**
1. Основа
2. Кнопки
3. Иконки
4. Статусы и метки
5. Поля и формы
6. Остальные компоненты
7. Страницы
8. Итог — список расхождений и общих компонентов

Коротко: стили — обычный CSS без библиотек, с токенами в `src/shared/styles/base.css`. Токены соблюдаются хорошо: размеры шрифта на 100% идут через `--fs-*`, цвета почти везде через `--tf-*`. Основные расхождения — в размерах (высоты кнопок и полей), в иконках и в том, что меню, тосты, ошибки и панели сделаны отдельно в каждом месте. Приоритетный список — в разделе 8.

---

## 1. Основа

### 1.1. Система стилей

- **Обычные CSS-файлы**, без Tailwind, CSS-модулей, styled-components и UI-библиотек. В `package.json` из визуальных зависимостей только `jspreadsheet-ce 5.0.4` (таблицы-листы), `pdfjs-dist 4.10.38` (просмотр PDF), `@tiptap/* 3.31.4` (редактор в переводчике).
- Конфига дизайн-системы как отдельного файла нет. Токены (CSS-переменные) объявлены в `:root` в [src/shared/styles/base.css](frontend/src/shared/styles/base.css). Там же сброс, поля форм, типографика, кнопки, `.badge`, `.status-dot`.
- Глобально подключаются в [src/main.tsx](frontend/src/main.tsx): `base.css`, `app-shell.css`, `sheet.css`. Остальные общие файлы импортируются компонентами: `list-page.css`, `modal.css`, `drawer.css`, `verification-status.css`.
- Остальные стили лежат рядом с фичами: 55 CSS-файлов, 4807 строк. Самые крупные: `ReferenceChat.css` (252), `nct.css` (238), `ResultStep.css` (230), `base.css` (228), `agent.css` (225), `utilFee.css` (217).
- Стили в `style={{…}}` встречаются в 18 местах: в основном размеры для canvas/SVG и CSS-переменные для раскладки. Цветов в них нет.
- CSS-переменные, которые выставляются из JS через `style.setProperty`, в CSS не объявлены: `--ag-width` (`usePanelLayout.ts:39`), `--rs-top/--rs-after/--rs-around` (`useTableFit.ts:18-20`), `--rs-min` (`ResultTable.tsx:84`), `--xs-top/--xs-below` (`ReviewSheet.tsx:220-221`), `--xp-top/--xp-below` (`ExcelPreview.tsx:64-65`).
- Локальные переменные «тона» внутри фич (одна идея, четыре разных имени): `--tone` (ReviewSheet.css:100-108, ReferenceChat.css:53-56), `--st` (translator.css:51-55), `--uf-state` (utilFee.css:130-132), `--paper`/`--line` (DropZone.css:3,9).

### 1.2. Шрифты

| Семейство | Откуда | Начертания | Где |
|---|---|---|---|
| **Golos Text** | Google Fonts, `index.html`: `family=Golos+Text:wght@400..600` | 400–600 (вариативный) | `--tf-font: "Golos Text", system-ui, "Segoe UI", Roboto, Arial, sans-serif` — весь интерфейс |
| **JetBrains Mono** | Google Fonts, `index.html`: `family=JetBrains+Mono:wght@400..600` | 400–600 | `--tf-mono: "JetBrains Mono", ui-monospace, Consolas, monospace` — `code`, `kbd`, коды ТН ВЭД (21 правило) |
| **TF Digits** | `@font-face` в base.css:7-14, тот же woff2 JetBrains Mono с fonts.gstatic.com, `unicode-range: U+0030-0039`, `size-adjust: 95%` | 400–600 | `--tf-num: "TF Digits", var(--tf-font)`: только цифры моноширинные (116 правил), плюс автоматически `time` и числовые/дата-поля |

Явных `font-family` в CSS: `var(--tf-num)` 116, `var(--tf-mono)` 21, `var(--tf-font)` 12, `inherit` 7. Вне CSS: canvas `context.font = '600 13px "JetBrains Mono", monospace'` (RoadGame.tsx:122) — шрифт задан строкой, без токена.

**Размеры.** Шкала в base.css:33-40 из 7 значений; в комментарии сказано «только эти 7 значений».

| Токен | Значение | Использований в CSS |
|---|---|---|
| `--fs-xs` | 11px | 153 (+1 `!important`) |
| `--fs-sm` | 12px | 218 (+2 `!important`) |
| `--fs-md` | 13px | 291 (+1 `!important`) |
| `--fs-base` | 14px | 45 |
| `--fs-lg` | 16px | 24 (+1 `!important`) |
| `--fs-xl` | 20px | 13 |
| `--fs-2xl` | 24px | 6 |

Вне шкалы: `font-size: 14px` у `:root` (base.css:20, совпадает с `--fs-base`), `.95em` у `button.copy-code` (CopyCode.css:7), `inherit` 7 раз, 13px в canvas (RoadGame.tsx:122). Ещё 5 `!important` на размерах: ResultStep.css ×3, calculatorPage.css ×1, AppHeader.css ×1.

**Начертания:** 600 — 286, 500 — 111, 400 — 60. Вне шкалы: `fontWeight: 700` inline у жирного текста в переводчике (TaggedText.tsx, `style?.bold ? 700`).

**Межстрочный интервал** — 23 разных значения: 1.45 ×43, 1.4 ×25, 1.35 ×17, 1.3 ×17, 1 ×15, 1.5 ×15, 18px ×6, 20px ×5, inherit ×4, 1.2 ×4, 1.15 ×4, 1.55 ×4, 16px ×3, 1.25 ×2, 32px ×2, 12px ×2, 0 ×1, 22px ×1, 17px ×1, 15px ×1, 14px ×1, 26px ×1, 1.1 ×1. Токенов для line-height нет.

**Межбуквенный интервал** — 9 значений: 0 ×32, .03em ×4, .02em ×3, .06em ×2, .04em ×2, `0.04em` ×1 (то же значение, другая запись, ReferenceChat.css), inherit ×2, .01em ×1, .05em ×1. Для заглавных надписей используются .02/.03/.04/.05/.06em одновременно.

### 1.3. Цвета

Палитра — 28 токенов в `:root`. Вне токенов встречаются 33 сырых значения, из них 31 раз `#fff`.

**Фон**

| Значение | Токен / место | Назначение |
|---|---|---|
| `#f6f7f5` | `--tf-bg` | фон страницы |
| `#fff` | `--tf-card` | карточки, поля, вторичные кнопки |
| `#f1f3f0` | `--tf-chip` | чипы, hover, отключённое поле |
| `#edf2ee` | `--tf-green-soft` | выбранное, активный пункт |
| `#eff2ee` | `--xl-head` | шапка Excel-таблиц |
| `#f6f8f6` | `--xl-hover` | hover строки Excel-таблиц |
| `--xl-active` | sheet.css (объявлена локально) | активная ячейка |
| `rgba(20, 30, 24, .35)` | `--tf-overlay` | затемнение под окнами |
| `rgba(12, 22, 16, .72)` | RowPhotos.css:5 | затемнение под просмотром фото строки |
| `rgba(13, 25, 18, .72)` | PhotoLightbox.css:54 | затемнение под лайтбоксом |
| `rgba(0, 0, 0, .5)` | RowPhotos.css:18 | подложка подписи на фото |
| `#18221c` | RowPhotos.css:11 | тёмный фон просмотрщика фото |
| `rgba(240, 248, 243, .92)` | ReferenceChat.css:192 | полупрозрачная подложка в чате |
| `rgba(255,255,255,…)` — .6, .3, .14, .12, .16, .4, .7, .35, 0 | ceramics.css:17, list-page.css:46, BudgetTool.css:19, RowPhotos.css:14-15, HomePage.css:62,86-87, GoodsCalculator.css:51, translator.css:76, ReferenceChat.css:234 | белые полупрозрачные слои: 9 разных значений альфы |

**Текст**

| Значение | Токен | Контраст на `#fff` / на `--tf-bg` |
|---|---|---|
| `#17201b` | `--tf-text` | 16.68 / 15.52 |
| `#4f5752` | `--tf-text-2` | 7.45 / 6.94 |
| `#5b635e` | `--tf-muted` (самый частый цвет: 319 использований) | 6.19 / 5.76 |
| `#626a65` | `--tf-faint` | 5.57 / 5.18 |
| `#2f7553` | **захардкожен** в `.eyebrow` (base.css:156), токена нет | 5.54 / 5.16 |
| `#fff` | на зелёных кнопках и фото | — |

**Границы**

| Значение | Токен | Где |
|---|---|---|
| `#e3e6e2` | `--tf-border` (`1px solid var(--tf-border)` — 143 раза) | рамки карточек, вторичных кнопок |
| `#eef0ed` | `--tf-border-inner` (= `--xl-grid`) | линии внутри таблиц |
| `#8a918c` | `--tf-border-strong` | рамки полей (контраст 3.23 на белом) |
| `#b8d3c1` | `--tf-green-border` | рамка выбранного |

Стили рамок: `1px solid` (основной), `1px dashed` ×5, `1.5px dashed` ×3, `1.5px solid` ×4 (agent.css, GoodsCalculator.css, GoodsEstimatesPage.css, utilFee.css), `2px solid` ×3, `2px dashed` ×1, `4px solid var(--tf-green)` ×1 (utilFee.css). Толщина рамки — 4 значения: 1, 1.5, 2, 4px.

**Акцент**

| Значение | Токен | Где |
|---|---|---|
| `#1e5b3c` | `--tf-green` | главная кнопка, активное, фокус; ещё захардкожен в canvas RoadGame.tsx:82 |
| `#174a30` | `--tf-green-hover` | hover главной кнопки |
| `rgba(30, 91, 60, .2)` | `--tf-focus-ring` | кольцо фокуса |
| `#c98a12` | `--tf-ai` | значок ИИ |
| `#a8dcbd` | GoodsCalculator.css:50 | светло-зелёный, без токена |

**Статусы**

| Тон | Текст | Фон | Рамка | Точка |
|---|---|---|---|---|
| ok | `#1c6b43` `--tf-ok` | `#eef7f1` `--tf-ok-bg` | — (нет токена) | `--tf-ok` |
| warn | `#7a4e00` `--tf-warn-text` | `#fff3d6` `--tf-warn-bg` | `#f0d58a` `--tf-warn-border` | `#e0a21b` `--tf-warn-dot` |
| error | `#a32626` `--tf-error` | `#fef2f2` `--tf-error-bg` | `#f1c9c9` `--tf-error-border` | `--tf-error` |
| info | `#2c4f86` `--tf-info` | `#eef2fa` `--tf-info-bg` | — (нет токена) | `--tf-info` |

Набор неполный: у ok и info нет `-border`, у info нет отдельной точки. Контраст текста на своём фоне: warn 6.53, error 6.71, ok 5.94, info 7.28.

**Цвета вне CSS** (canvas): RoadGame.tsx:81-116 — `#1d2a22`, `#1e5b3c`, `#8a948e`, `#d7ddd8`, `#c3cbc5`, `#c8372d` ×2, `#ffffff`, `rgba(255,255,255,.35)`, `#cfe3d6`. Белая заливка фото: `#ffffff` в photos.ts:20 и compressPhoto.ts:29, `#fff` в resizePhoto.ts:16.

**Градиенты** — 11 штук: calculatorPage.css:15, ImportStep.css:9, ReviewStep.css:138, HomePage.css:86-89 и 100, DropZone.css:5-7.

**Почти одинаковые оттенки** (ΔE CIE76 < 3 — на глаз почти не отличить):

| ΔE | Пара |
|---|---|
| 0.44 | `--tf-bg #f6f7f5` ↔ `--xl-hover #f6f8f6` |
| 0.72 | `--tf-green-soft #edf2ee` ↔ `--xl-head #eff2ee` |
| 0.77 | `--tf-chip #f1f3f0` ↔ `--xl-head #eff2ee` |
| 0.87 | `--tf-border-inner #eef0ed` ↔ `--xl-head #eff2ee` |
| 1.05 | `--tf-border-inner #eef0ed` ↔ `--tf-chip #f1f3f0` |
| 1.21 | `--tf-text #17201b` ↔ `#18221c` (RowPhotos.css:11) |
| 1.26 | `--tf-border-inner #eef0ed` ↔ `--tf-green-soft #edf2ee` |
| 1.32 | `--tf-chip #f1f3f0` ↔ `--tf-green-soft #edf2ee` |
| 1.56 | `--tf-border-strong #8a918c` ↔ `#8a948e` (RoadGame.tsx:83) |
| 1.62 | `--tf-bg #f6f7f5` ↔ `--tf-chip #f1f3f0` |
| 2.24 | `--tf-green-soft #edf2ee` ↔ `--tf-ok-bg #eef7f1` |
| 2.86 | `--tf-muted #5b635e` ↔ `--tf-faint #626a65` |
| 4.99 | `--tf-text-2 #4f5752` ↔ `--tf-muted #5b635e` |

Вывод: светлые серо-зелёные фоны `#eef0ed / #eff2ee / #edf2ee / #f1f3f0` — это четыре токена, которые на глаз не различаются. Три серых текста `#4f5752 / #5b635e / #626a65` идут с шагом ΔE 3–5. Зелёных — пять: `#1e5b3c`, `#174a30`, `#1c6b43`, `#2f7553`, `#a8dcbd`. Оранжево-жёлтых — два: `#e0a21b` (warn-dot) и `#c98a12` (ai).

**Захардкоженный `#fff` вместо `var(--tf-card)`** — 31 раз в 19 файлах: DirectoryTransfer.css:17, ExportCheckPage.css:54, GoodsEstimatesPage.css:22, agent.css:148, documents.css:29, GoodsCalculator.css:24,47, EstimatesSidebar.css:21, CalculationErrors.css:9,10, ResultStep.css:98, ReviewSheet.css:103,120, RowPhotos.css:14,18,35, HomePage.css:58,62, ReferenceChat.css:76,172,181,249, nct.css:28, translator.css:76,88,124, AppHeader.css:168, PhotoLightbox.css:33. Чаще всего это белый текст на зелёном, то есть по смыслу нужен токен вида `--tf-on-green`, а его нет.

### 1.4. Скругления

| Значение | Раз | Примечание |
|---|---|---|
| `var(--tf-radius)` = 8px | 175 (+1 `!important`) | кнопки, поля, мелкие блоки |
| `var(--tf-radius-card)` = 12px | 82 | карточки, окна, выпадашки |
| `50%` | 32 | круги, точки |
| `999px` | 27 (+4 в составных) | плашки, чипы |
| `var(--tf-radius-sm)` = 4px | 19 | мелкие метки |
| `0` | 12 | |
| `6px` | 5 | `option` в base.css:131, nct.css ×4 — вне токенов |
| `5px` | 4 | nomenclature.css, RowPhotos.css, ReferenceChat.css, AppHeader.css |
| `2px` | 4 | agentLog.css, SirCompareModal.css, ReferenceChat.css |
| `3px` | 2 | calculatorPage.css, ReviewSheet.css (`0 3px 0 0`) |
| `16px` | 6 | пузыри чата `16px 16px 4px 16px` / `16px 16px 16px 4px` (ReferenceChat.css) |

Итого 9 разных радиусов: 2, 3, 4, 5, 6, 8, 12, 16px и 999px/50%. Вне токенов — 2, 3, 5, 6, 16px.

### 1.5. Тени

| Значение | Раз |
|---|---|
| `var(--tf-shadow-pop)` = `0 12px 32px rgba(23, 32, 27, .14)` | 30 |
| `none` | 11 |
| `0 0 0 3px var(--tf-focus-ring)` — фокус кольцом-тенью | 9 |
| `var(--tf-shadow-1)` = `0 1px 2px rgba(23, 32, 27, .08)` | 5 |
| `var(--tf-shadow-modal)` = `0 20px 60px rgba(23, 32, 27, .22)` | 3 |
| `inset 3px 0 0 var(--tf-green)` (полоса слева) | 2 |
| `inset 3px 0 0 var(--st)` | 2 |
| `inset 2px 0 0 var(--tf-green)` | 1 (agent.css) |
| `0 0 0 2px var(--tf-focus-ring)` | 1 (ResultStep.css) |
| `0 0 0 3px var(--tf-green-border)` | 1 (documents.css) |
| `0 0 0 4px var(--tf-warn-border)` | 1 (HomePage.css) |
| `-12px 0 32px rgba(23, 32, 27, .16)` | 1 (ResultStep.css:167) — боковая панель, вне токенов |
| `inset 0 0 0 1px …`, `inset 0 0 0 1.5px currentColor`, `inset 0 0 0 2px var(--tf-green)`, `inset 0 -2px 0 var(--tf-green)`, `inset -1px 0 0 var(--tf-border)`, `0 5px 0 -4px var(--tf-border-inner)`, `0 0 0 1px var(--tf-border)`, `0 0 0 1px var(--tf-green-border)` | по 1 |
| выделение ячеек в sheet.css (4 inset через `--sel-*`) | 1 |

22 разных значения. Тень-фокус бывает трёх толщин: 2px, 3px и 4px. Полоса слева бывает 2px и 3px.

**Фокус** — 4 способа: `outline: 2px solid var(--tf-focus-ring)` ×27, `outline: 2px solid var(--tf-green)` ×21 (у кнопок с `outline-offset: 2px`), `box-shadow: 0 0 0 3px var(--tf-focus-ring)` ×9, `outline: none` ×18 (CodeCheck, employees, agent, BudgetTool, AntiDumpingChooser, ResultStep и др.; в части из них вместо обводки тень `0 0 0 3px`).

### 1.6. Отступы

Все px-значения в `padding / margin / gap` (с полными и краткими записями):

| px | Раз | | px | Раз |
|---|---|---|---|---|
| 8 | 431 | | 24 | 28 |
| 12 | 346 | | 32 | 19 |
| 6 | 236 | | 28 | 7 |
| 4 | 229 | | 40 | 6 |
| 16 | 155 | | 5 | 4 |
| 2 | 118 | | 3, 7, 14, 30, 36 | по 3 |
| 20 | 40 | | 15, 26, 50, 52, 64 | по 2 |
| 10 | 35 | | 11, 18, 22, 38, 42, 44, 48, 56, 70, 104 | по 1 |
| 1 | 30 | | отрицательные −1, −2, −4, −6, −8, −16 | 17 |

Сетка фактически 2/4px: 4, 6, 8, 12, 16 покрывают ~85%. Вне сетки 4px: 1, 2, 3, 5, 6, 7, 10, 11, 14, 15, 18, 22, 26, 30, 38, 42, 50, 70. Чаще всего из них встречаются 6px (236) и 10px (35).

Самые частые `padding`: `8px 12px` ×69, `0 12px` ×25, `12px 16px` ×20, `6px 12px` ×18, `8px 16px` ×16. Всего 141 уникальное значение `padding`, 35 — `gap`, 53 — `margin`. Токенов отступов нет.

**z-index**: токены `--z-dropdown 40` ×11, `--z-overlay 70` ×8, `--z-toast 100` ×4, `--z-header 60` ×1. Плюс сырые числа 1 ×8, 2 ×12, 3 ×5, 4 ×3, 5 ×4, 6 ×3 и `calc(var(--z-dropdown) + 5)` (agent.css), `calc(var(--z-overlay) + 1)` (PhotoLightbox.css).

**Переходы** — 20 вариантов. Длительности: .1s, .12s, .15s, .3s. Иногда с `ease-out`, иногда без.

**Прозрачность отключённого/приглушённого** — 13 значений: .25, .3, .35, .4, .45, .5, .55, .6, .7, .8, .85, 0, 1. Для «отключено» используются .45 (base), .5, .55 и .6.

---

## 2. Кнопки

**Общего React-компонента `<Button>` нет** (проверено: в `src/**/*.tsx` нет ни `function Button`, ни `const Button`; есть только узкие обёртки `CopyButton` — src/shared/components/CopyCode/CopyButton.tsx:7, `BudgetRunButton` — src/features/goods/components/BudgetTool/BudgetTool.tsx:75, `DocumentsButton` — src/features/goods/agent/DocumentsAnswer.tsx:19). Все кнопки — голый `<button>` с классами. Всего в `src/**/*.tsx` (без тестов) **337 `<button>`** в 89 файлах, плюс 14 `<label>` с видом кнопки (выбор файла), 3 `<summary>` с классом `.icon-button`, 1 `<Link class="secondary">` и 1 `div role="button"`.

**Базовый набор — src/shared/styles/base.css:107-108, 184-213.** Токены: `--tf-green #1e5b3c`, `--tf-green-hover #174a30`, `--tf-card #fff`, `--tf-border #e3e6e2`, `--tf-muted #5b635e`, `--tf-chip #f1f3f0`, `--tf-text #17201b`, `--tf-text-2 #4f5752`, `--tf-error #a32626`, `--tf-error-border #f1c9c9`, `--tf-error-bg #fef2f2`, `--tf-faint #626a65`, `--tf-radius 8px`, `--fs-md 13px`.

| Класс | Высота (расчёт) | padding | Рамка | Скругление | Фон / текст | Шрифт | Состояния |
|---|---|---|---|---|---|---|---|
| `<button>` без класса — основная | **32** = 6+20+6 | 6px 12px | 0 | 8px | `--tf-green` #1e5b3c / #fff | 13px / 600, line-height 20px | `:hover:not(:disabled)` → #174a30 (base.css:107); `:disabled` opacity .45, cursor not-allowed (:108); `:focus-visible` outline 2px #1e5b3c, offset 2px (:198); transition .12s |
| `.secondary` | **32** = 1+5+20+5+1 | 5px 11px | 1px #e3e6e2 | 8px | #fff / #17201b | 13/600 | hover рамка #5b635e, фон #f1f3f0 (:200) |
| `.danger` | 32 | 5px 11px | 1px #e3e6e2 | 8px | #fff / #a32626 | 13/600 | hover рамка #f1c9c9, фон #fef2f2 (:202) |
| `.icon-button` | **32×32** | 0 | 1px #e3e6e2 | 8px | #fff / #4f5752 | — | hover как `.secondary`; `.danger` hover текст #a32626 (:206) |
| `.icon-button.ghost` | 32×32 | 0 | прозрачная | 8px | прозрачный / #4f5752 | — | hover фон #f1f3f0, текст #17201b (:205) |
| `.icon-button.sm` | **28×28** | 0 | — | 8px | — | — | — |
| `button.sm` (основная) | **26** = 4+18+4 (рамки нет!) | 4px 12px | 0 | 8px | #1e5b3c / #fff | line-height 18px | как основная |
| `.secondary.sm` / `.danger.sm` | **28** = 1+4+18+4+1 | 4px 11px | 1px | 8px | — | line-height 18px | — |
| `.button-link` | по строке (line-height: inherit) | 0 | 0 | — | без фона / #1e5b3c | inherit / **500** | hover underline, фон none (:212); disabled текст #626a65 (:213) + opacity .45 от `button:disabled` |

Важные особенности каскада:
- **Порядок подключения CSS:** `src/main.tsx:3-4` импортирует `App` (а с ним все CSS страниц) *до* `base.css`, все страницы импортируются статически (`src/app/App.tsx:4-23`, `lazy` нет). Значит base.css стоит в бандле последним и **выигрывает любую ничью по специфичности**. Поэтому в нескольких CSS есть комментарий «кнопки с двумя классами — чтобы перебить общий стиль button / button:hover» (list-page.css:4, drawer.css:3, agent.css:5, AppHeader.css:1, HomePage.css:4, ReferenceChat.css:1, DirectoryPickerModal.css:3, EstimatesSidebar.css:4, agentLog.css:3).
- `button:hover:not(:disabled)` имеет специфичность (0,2,1): правило вида `.x:hover` (0,2,0) или `.x button:hover` (0,2,1) ему **проигрывает** — фон на hover становится #174a30 (список — в «Кнопки в обход…»).
- Комментарий в base.css:183 обещает «.sm — 28px», но основная `.sm` выходит **26px** (у неё нет рамки 1px, которая есть у `.secondary`).
- Токен `--fs-base: 14px` подписан «основной текст, поля, кнопки» (base.css:36), а все кнопки базы — `--fs-md` 13px.
- `.secondary.active` (вторичная-переключатель: рамка #1e5b3c, фон `--tf-green-soft` #edf2ee) объявлена не в base.css, а в src/shared/styles/list-page.css:33.
- `label`, `summary` и `a` не получают правила `button` (шрифт 13/600, line-height 20, скругление 8px). Поэтому каждая «кнопка-label» дописывает их сама, по-разному (см. ниже).

Расшифровка столбцов: «Высота» — значение в CSS или сумма padding + line-height + рамка; «Цвета» — фон / текст / рамка; «Иконка»: SVG — компонент из icons.tsx или встроенный `<svg>`, «символ» — значок текстом (×, ‹ ›, ↑ ↓, ⇅, ★, ⇄, 🗑, ✓, ⚠, →, +).

### 2.1. Все `<button>` по страницам

#### База документов — /documents-base (16)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| × (aria-label нет) | src/features/documentsBase/DocumentsBasePage.tsx:74 | /documents-base | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| Ответы | src/features/documentsBase/DocumentsBasePage.tsx:78 | /documents-base | сегмент / вкладка (.dir-seg button) | `{tab === 'codes' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Кэш актов | src/features/documentsBase/DocumentsBasePage.tsx:79 | /documents-base | сегмент / вкладка (.dir-seg button) | `{tab === 'acts' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Локальная база | src/features/documentsBase/DocumentsBasePage.tsx:80 | /documents-base | сегмент / вкладка (.dir-seg button) | `{tab === 'local' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Сравнение | src/features/documentsBase/DocumentsBasePage.tsx:81 | /documents-base | сегмент / вкладка (.dir-seg button) | `{tab === 'compare' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Изменения актов | src/features/documentsBase/DocumentsBasePage.tsx:82 | /documents-base | сегмент / вкладка (.dir-seg button) | `{tab === 'updates' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Ошиблась справка / Ошиблась база | src/features/documentsBase/DocumentsBasePage.tsx:309 | /documents-base | основная .sm ↔ вторичная .sm | `{row.reviews?.[difference.key] === verdict ? 'sm' : 'secondary sm'}` | **26 ↔ 28** (прыгает) | 4px 12px | 8px | #1e5b3c / #fff | — | hover #174a30 · disabled .45 · focus-visible |
| × (aria-label нет) | src/features/documentsBase/LegalActsUpdates.tsx:44 | /documents-base | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| Проверить сейчас / Проверка идёт… | src/features/documentsBase/LegalActsUpdates.tsx:48 | /documents-base | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Учтено | src/features/documentsBase/LegalActsUpdates.tsx:101 | /documents-base | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Применить | src/features/documentsBase/LegalActsUpdates.tsx:131 | /documents-base | основная .sm | `sm` | **26** (4+18+4, без рамки) | 4px 12px | 8px | #1e5b3c / #fff | — | hover #174a30 · disabled .45 · focus-visible |
| Отклонить | src/features/documentsBase/LegalActsUpdates.tsx:132 | /documents-base | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Отклонить | src/features/documentsBase/LegalActsUpdates.tsx:157 | /documents-base | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Одобрить — сделать действующей | src/features/documentsBase/LegalActsUpdates.tsx:158 | /documents-base | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Строки перечня (act.items) | src/features/documentsBase/LocalActs.tsx:83 | /documents-base | сегмент / вкладка (.dir-seg button) | `{view === 'rows' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Текст акта | src/features/documentsBase/LocalActs.tsx:84 | /documents-base | сегмент / вкладка (.dir-seg button) | `{view === 'text' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |

#### База решений — /decisions (15)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Удалить | src/features/decisions/DecisionDrawer.tsx:97 | /decisions | опасная | `danger dc-delete` | 32 | 5px 11px +1px | 8px | #fff, рамка #e3e6e2, текст --tf-error #a32626 | — | hover рамка --tf-error-border #f1c9c9, фон --tf-error-bg #fef2f2 · disabled |
| Отклонить | src/features/decisions/DecisionDrawer.tsx:98 | /decisions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сохранить без проверки | src/features/decisions/DecisionDrawer.tsx:99 | /decisions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Отметить «Проверено» / Сохранить | src/features/decisions/DecisionDrawer.tsx:100 | /decisions | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| (aria: «Открыть фото крупно») | src/features/decisions/DecisionDrawer.tsx:111 | /decisions | фото-миниатюра | `dc-photo` | 120×120 | 0 | 8px | фон #f1f3f0, рамка #e3e6e2 | SVG | hover рамка #1e5b3c |
| Отмена | src/features/decisions/DecisionImport.tsx:167 | /decisions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Импортировать N / Заменить базу (N) / Загружаем… | src/features/decisions/DecisionImport.tsx:168 | /decisions | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Отмена | src/features/decisions/DecisionManual.tsx:62 | /decisions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Добавить / Сохраняем… | src/features/decisions/DecisionManual.tsx:63 | /decisions | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| (aria: «Убрать фото») | src/features/decisions/DecisionManual.tsx:68 | /decisions | фото-миниатюра | `dc-photo` | 120×120 | 0 | 8px | фон #f1f3f0, рамка #e3e6e2 | SVG | hover рамка #1e5b3c |
| Импорт базы из Excel | src/features/decisions/DecisionsPage.tsx:99 | /decisions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| + Добавить вручную | src/features/decisions/DecisionsPage.tsx:100 | /decisions | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| {фильтр} {счётчик} | src/features/decisions/DecisionsPage.tsx:111 | /decisions | сегмент / вкладка (.dir-seg button) | `{'${filter === item.value ? 'active' : ''}${item.value === 'pending' && (stats?.pending ?? 0) > 0 ? ' warn' : ''}'}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| (aria: «Открыть фото») | src/features/decisions/DecisionsPage.tsx:129 | /decisions | фото-миниатюра | `dc-thumb` | авто | 0 | **4px** | none | SVG | hover img рамка #1e5b3c |
| Показать ещё | src/features/decisions/DecisionsPage.tsx:147 | /decisions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |

#### Вход / регистрация — /login, /register (6)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Показать / Скрыть | src/features/auth/LoginPage.tsx:37 | / | текстовая внутри поля | `password-toggle` | 28 (4+20+4) | 4px 6px | 8px | прозрачная, #5b635e **11px**/600 | — | hover прозрачная, #1e5b3c |
| Войти / Входим… | src/features/auth/LoginPage.tsx:39 | / | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Нет аккаунта? Зарегистрироваться | src/features/auth/LoginPage.tsx:41 | / | вторичная | `secondary auth-switch` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Показать / Скрыть | src/features/auth/RegisterPage.tsx:38 | / | текстовая внутри поля | `password-toggle` | 28 (4+20+4) | 4px 6px | 8px | прозрачная, #5b635e **11px**/600 | — | hover прозрачная, #1e5b3c |
| Создать аккаунт / Создаём… | src/features/auth/RegisterPage.tsx:41 | / | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Уже есть аккаунт? Войти | src/features/auth/RegisterPage.tsx:43 | / | вторичная | `secondary auth-switch` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |

#### Главная — / (20)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Повторить | src/features/home/HomePage.tsx:108 | / | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Копировать / Скопировано | src/features/home/ReferenceChat/Answer.tsx:99 | / | текстовая | `button-link rc-copy` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | SVG | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Перевести на китайский / Перевод… | src/features/home/ReferenceChat/Answer.tsx:100 | / | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| {заголовок вопроса} (+ значок фото, «Чат {автор}») | src/features/home/ReferenceChat/HistoryList.tsx:62 | / | строка списка | `rc-history-open` | авто | 8px 32px 8px 12px | 8px | прозрачная, #17201b 500 | SVG | hover #f1f3f0 |
| × (aria: «Удалить вопрос «…»») | src/features/home/ReferenceChat/HistoryList.tsx:67 | / | только иконка (ghost .sm) | `icon-button ghost sm rc-history-remove` | 28×28 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0 |
| История · N | src/features/home/ReferenceChat/ReferenceChat.tsx:341 | / | вторичная | `secondary rc-history-toggle` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| + Новый вопрос | src/features/home/ReferenceChat/ReferenceChat.tsx:343 | / | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сыграть, пока ИИ ищет код | src/features/home/ReferenceChat/ReferenceChat.tsx:370 | / | вторичная-копия (.rc-game-open) | `rc-game-open` | ≈28 (4+18+4+2) | 4px 12px +1px | 8px | #fff, рамка #e3e6e2, #5b635e 12px | — | **hover проигрывает базе → фон #174a30, текст #17201b** |
| × (aria: «Убрать фото») | src/features/home/ReferenceChat/ReferenceChat.tsx:378 | / | только иконка (×) | `—` | 20×20 | 0, рамка 2px #fff | **50%** | фон #4f5752, #fff | символ | **hover не задан → #174a30** |
| (aria: «Остановить») | src/features/home/ReferenceChat/ReferenceChat.tsx:397 | / | только иконка (основная) | `rc-send` | 34×34 | 0 | 8px | #1e5b3c / #fff | SVG | hover #174a30 · disabled |
| (aria: «Отправить») | src/features/home/ReferenceChat/ReferenceChat.tsx:400 | / | только иконка (основная) | `rc-send` | 34×34 | 0 | 8px | #1e5b3c / #fff | SVG | hover #174a30 · disabled |
| (aria: «Закрыть игру») | src/features/home/ReferenceChat/RoadGame.tsx:70 | / | только иконка | `rc-game-close` | 24×24 | 0 | 8px | none, #5b635e | SVG | **hover проигрывает базе → #174a30** |
| Готово | src/features/home/ReferenceChat/ShareDialog.tsx:64 | / | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Открыть доступ (N) | src/features/home/ReferenceChat/ShareDialog.tsx:65 | / | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| × (aria: «Закрыть доступ: {имя}») | src/features/home/ReferenceChat/ShareDialog.tsx:77 | / | только иконка (×) | `—` | 22×22 | 0 | **50%** | прозрачная, #5b635e | символ | hover rgba(255,255,255,.7), #a32626 |
| Поделиться с сотрудником | src/features/home/ReferenceChat/Thread.tsx:43 | / | вторичная-копия (.copy-answer button) | `share` | 30 | 0 12px +1px | 8px | #fff, рамка #e3e6e2, #4f5752 12/500 | SVG | hover · .copied рамка/текст #1e5b3c · focus-visible offset 1px |
| (aria: «Открыть фото крупно») | src/features/home/ReferenceChat/Thread.tsx:59 | / | фото-миниатюра | `—` | по фото | 0 | 8px / 4px | рамка #e3e6e2 | SVG | hover рамка #1e5b3c |
| Повторить | src/features/home/ReferenceChat/Thread.tsx:78 | / | вторичная .sm | `secondary sm rc-retry` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| {заголовок шага} {код ТН ВЭД} | src/features/home/ReferenceChat/Thread.tsx:131 | / | пункт навигации (.rc-nav) | `{turn.id === active ? '${turn.tone} active' : turn.tone}` | авто | 4px | 8px | прозрачная; .active #edf2ee | — | hover #f1f3f0 |
| Ход поиска · N шагов ▾/▴ | src/features/home/ReferenceChat/Thread.tsx:177 | / | чип-переключатель (.rc-steps) | `—` | 30 (4+20+4+2) | 4px 12px +1px | **999px** | #fff, рамка #e3e6e2, #4f5752 12/600 | символ | hover #f1f3f0 · disabled opacity 1 |

#### Журнал агента — /agent-log (5)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| (фото; aria: «Фото N») | src/features/agentLog/AgentLogEntry.tsx:67 | /agent-log | фото-миниатюра | `—` | по фото | 0 | 8px / 4px | рамка #e3e6e2 | SVG | hover рамка #1e5b3c |
| × (aria-label нет) | src/features/agentLog/AgentLogPage.tsx:59 | /agent-log | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| ← Новее | src/features/agentLog/AgentLogPage.tsx:105 | /agent-log | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Старее → | src/features/agentLog/AgentLogPage.tsx:106 | /agent-log | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| option.label | src/features/agentLog/AgentLogPage.tsx:119 | /agent-log | сегмент / вкладка (.dir-seg button) | `{option.value === value ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |

#### Журнал действий — /user-actions (3)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| × (aria-label нет) | src/features/userActions/UserActionsPage.tsx:58 | /user-actions | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| ← Новее | src/features/userActions/UserActionsPage.tsx:104 | /user-actions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Старее → | src/features/userActions/UserActionsPage.tsx:105 | /user-actions | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |

#### Керамика — /ceramics, /ceramics/base (24)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Закрыть | src/features/ceramics/components/BaseImport.tsx:127 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Загрузить N / Загрузка… | src/features/ceramics/components/BaseImport.tsx:154 | /ceramics | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| × (aria-label нет) | src/features/ceramics/components/BaseTab.tsx:80 | /ceramics | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| × (aria-label нет) | src/features/ceramics/components/BaseTab.tsx:81 | /ceramics | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| Загрузить из Excel | src/features/ceramics/components/BaseTab.tsx:99 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| + Добавить марку | src/features/ceramics/components/BaseTab.tsx:100 | /ceramics | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Удалить | src/features/ceramics/components/BaseTab.tsx:118 | /ceramics | текстовая опасная | `button-link cer-delete` | по строке | 0 | — | без фона, --tf-error #a32626 | — | hover underline |
| Показать ещё N | src/features/ceramics/components/BaseTab.tsx:126 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| × (aria-label нет) | src/features/ceramics/components/MatchTab.tsx:176 | /ceramics | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| Строки файла / Скрыть строки | src/features/ceramics/components/MatchTab.tsx:195 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Остановить | src/features/ceramics/components/MatchTab.tsx:198 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Подобрать → / Подобрать заново → | src/features/ceramics/components/MatchTab.tsx:199 | /ceramics | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| {фильтр} N (+ точка-статус) | src/features/ceramics/components/MatchTab.tsx:223 | /ceramics | сегмент / вкладка (.dir-seg button) | `{filter === item.value ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Скачать CSV | src/features/ceramics/components/MatchTab.tsx:229 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Отмена | src/features/ceramics/components/ProductForm.tsx:43 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сохранить / Сохраняем… | src/features/ceramics/components/ProductForm.tsx:44 | /ceramics | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| {тип изделия} NN% | src/features/ceramics/components/ResultDetails.tsx:99 | /ceramics | чип (.cer-chip) | `{draft.productType === candidate.productType ? 'cer-chip active' : 'cer-chip'}` | 28 | 0 12px +1px | **999px** | #fff, рамка #e3e6e2, #4f5752 11px/600; .active рамка #1e5b3c, фон #edf2ee | — | hover #f1f3f0 · .active |
| {размер} {источники} | src/features/ceramics/components/ResultDetails.tsx:124 | /ceramics | чип (.cer-chip) | `{sizeKey(size) === sizeKey(choice.size) ? 'cer-chip active' : 'cer-chip'}` | 28 | 0 12px +1px | **999px** | #fff, рамка #e3e6e2, #4f5752 11px/600; .active рамка #1e5b3c, фон #edf2ee | — | hover #f1f3f0 · .active |
| option.price option.count раз | src/features/ceramics/components/ResultDetails.tsx:133 | /ceramics | чип (.cer-chip) | `{normalizeNumber(draft.price) === option.price ? 'cer-chip active' : 'cer-chip'}` | 28 | 0 12px +1px | **999px** | #fff, рамка #e3e6e2, #4f5752 11px/600; .active рамка #1e5b3c, фон #edf2ee | — | hover #f1f3f0 · .active |
| Сбросить | src/features/ceramics/components/ResultDetails.tsx:157 | /ceramics | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Готово → | src/features/ceramics/components/ResultDetails.tsx:158 | /ceramics | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| (aria: «Открыть фото») | src/features/ceramics/components/ResultsTable.tsx:70 | /ceramics | фото-миниатюра | `cer-thumb` | 30×30 | 0 !important | 8px !important | фон #f1f3f0 !important | SVG | hover img scale 1.06 |
| Повторить | src/features/ceramics/components/ResultsTable.tsx:89 | /ceramics | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| › (aria: «Подробнее / Свернуть») | src/features/ceramics/components/ResultsTable.tsx:90 | /ceramics | только иконка (ghost .sm) | `icon-button ghost sm cer-chevron` | 28×28 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0 |

#### НКТ — /nct[/id] (28)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| {label} — «Скачать» / «Единица» | src/features/nct/ActionMenu.tsx:39 | /nct[/id] | вторичная-выпадашка (`secondary nct-menu-button`) / `.nct-head-menu` | `{className}` | 32 / 24 | 5px 30px 5px 11px / 0 22px 0 6px | 8px / 6px | #fff + SVG-стрелка; head-menu прозрачная | — | expanded рамка #5b635e, фон #f1f3f0 / hover #f1f3f0 |
| {пункт} {пояснение} | src/features/nct/ActionMenu.tsx:44 | /nct[/id] | пункт меню (.nct-action-menu-wide) | `—` | min 34 | 8px 10px | 6px | none, #17201b | — | hover #f1f3f0 |
| Создать партию · N / Обработка… | src/features/nct/InvoiceImport.tsx:108 | /nct[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| (aria: «Удалить партию») | src/features/nct/NctBatchPage.tsx:184 | /nct[/id] | только иконка (ghost danger) | `icon-button ghost danger nct-delete` | **36×36** | 0, иконка 17px | 8px | прозрачная, #5b635e | SVG | hover #fef2f2, #a32626 |
| Отправить в НКТ · N / Отправить выбранные в НКТ · N | src/features/nct/NctBatchPage.tsx:190 | /nct[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| {фильтр} N | src/features/nct/NctBatchPage.tsx:213 | /nct[/id] | сегмент / вкладка (.dir-seg button) | `{[filter === item.value ? 'active' : '', item.value === 'action' && counts.action > 0 ? 'warn' : ''].join(' ').trim() \|\| undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Подтвердить ОКТРУ · N | src/features/nct/NctBatchPage.tsx:221 | /nct[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | SVG | как .secondary |
| Снять выбор | src/features/nct/NctBatchPage.tsx:224 | /nct[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Подтвердить | src/features/nct/NctBatchPage.tsx:325 | /nct[/id] | текстовая | `button-link nct-confirm` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit — **.nct-confirm 11px (nct.css:144) проигрывает .button-link** | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Отправить повторно | src/features/nct/NctBatchPage.tsx:333 | /nct[/id] | текстовая | `button-link nct-confirm` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit — **.nct-confirm 11px (nct.css:144) проигрывает .button-link** | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Опубликовать | src/features/nct/NctBatchPage.tsx:335 | /nct[/id] | текстовая | `button-link nct-confirm` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit — **.nct-confirm 11px (nct.css:144) проигрывает .button-link** | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Сбросить | src/features/nct/NctBatchPage.tsx:337 | /nct[/id] | текстовая | `button-link nct-confirm` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit — **.nct-confirm 11px (nct.css:144) проигрывает .button-link** | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Создать заново | src/features/nct/NctBatchPage.tsx:339 | /nct[/id] | текстовая | `button-link nct-confirm` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit — **.nct-confirm 11px (nct.css:144) проигрывает .button-link** | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Использовать | src/features/nct/NctBatchPage.tsx:388 | /nct[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Продолжить с новой карточкой | src/features/nct/NctBatchPage.tsx:391 | /nct[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Назад к партиям | src/features/nct/NctPage.tsx:38 | /nct[/id] | вторичная-копия (.nct-crumb) | `nct-crumb` | 28 | 0 10px 0 6px +1px | 8px | #fff, рамка #e3e6e2, #4f5752 12/500 | SVG | hover рамка #b8d3c1, фон #edf2ee, #1e5b3c |
| Справочники и настройки | src/features/nct/NctPage.tsx:42 | /nct[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Загрузить инвойс | src/features/nct/NctPage.tsx:43 | /nct[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| label | src/features/nct/OktruPicker.tsx:60 | /nct[/id] | ячейка-выпадашка (.nct-cell.nct-picker) | `{remark ? 'nct-cell nct-picker remark' : 'nct-cell nct-picker'}` | 26 | 0 26px 0 6px +1px | **4px** | прозрачная, стрелка SVG | — | hover рамка #e3e6e2, фон #fff · focus рамка #1e5b3c · expanded |
| /* Процент не отрывается от последнего слова при переносе длинного наз | src/features/nct/OktruPicker.tsx:68 | /nct[/id] | пункт меню (.nct-picker-menu) | `{item.code === row.fields.oktru ? 'active' : undefined}` | min 34 | 6px 10px | **6px** | none, #17201b 13/400; .active #edf2ee 600 | SVG | hover/focus-visible #f1f3f0, outline: none |
| row.oktruName \|\| row.fields.oktru | src/features/nct/OktruPicker.tsx:74 | /nct[/id] | пункт меню (.nct-picker-menu) | `active` | min 34 | 6px 10px | **6px** | none, #17201b 13/400; .active #edf2ee 600 | SVG | hover/focus-visible #f1f3f0, outline: none |
| Другой код… | src/features/nct/OktruPicker.tsx:77 | /nct[/id] | пункт меню (.nct-picker-menu) | `{searching ? 'other open' : 'other'}` | min 34 | 6px 10px | **6px** | none, #17201b 13/400; .active #edf2ee 600 | SVG | hover/focus-visible #f1f3f0, outline: none |
| item.name item.code | src/features/nct/OktruPicker.tsx:120 | /nct[/id] | пункт списка (.nct-oktru-search) | `{item.code === current ? 'active' : undefined}` | авто | 6px 10px | **6px** | none, #17201b 13/400 | — | hover/focus-visible #f1f3f0, outline: none |
| Закрыть | src/features/nct/SettingsDrawer.tsx:46 | /nct[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сохранить настройки / Сохранение… | src/features/nct/SettingsDrawer.tsx:47 | /nct[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Страны и единицы из API НКТ / Обновление… | src/features/nct/SettingsDrawer.tsx:75 | /nct[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| (aria: «Убрать «{единица}»») | src/features/nct/SettingsDrawer.tsx:133 | /nct[/id] | только иконка (.nct-units .icon-button) | `icon-button` | 28×28 | 0 | 8px | рамка прозрачная, фон none, #5b635e, иконка 12px | SVG | hover база .icon-button (рамка #5b635e, фон #f1f3f0) |
| unit.name unit.code | src/features/nct/SettingsDrawer.tsx:150 | /nct[/id] | пункт списка (.nct-unit-menu) | `{index === active ? 'active' : undefined}` | min 34 | 6px 10px | **6px** | none, #17201b 13/400; .active #f1f3f0 | — | **hover не задан → #174a30 (база)** |

#### Номенклатура — /directory/nomenclature (11)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Ставки по производителям / Скрыть ставки по производителям | src/features/directories/nomenclature/AntiDumpingPanel.tsx:49 | /directory/nomenclature | текстовая | `button-link dump-more` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| {код ТН ВЭД} | src/features/directories/nomenclature/AntiDumpingPanel.tsx:53 | /directory/nomenclature | чип-код (.dump-codes button) | `{code.length === 10 ? '' : 'heading'}` | ≈19 (1+лх+1) | 1px 6px +1px | **5px** | #fff, рамка #e3e6e2, моно 11px | — | hover рамка #1e5b3c, фон #edf2ee · .heading пунктир |
| ещё N | src/features/directories/nomenclature/AntiDumpingPanel.tsx:54 | /directory/nomenclature | текст-ссылка в ряду чипов (.dump-codes-more) | `dump-codes-more` | ≈19 | 1px 6px, рамка 0 | 5px | фон #fff, текст #1e5b3c 11px/600 | — | hover рамка #1e5b3c, фон #edf2ee |
| Проверить коды | src/features/directories/nomenclature/CodeCheck.tsx:62 | /directory/nomenclature | вторичная-переключатель | `{open ? 'secondary active' : 'secondary'}` | 32 | 5px 11px +1px | 8px | #fff; .active: рамка #1e5b3c, фон --tf-green-soft #edf2ee | — | hover · .active (list-page.css:33) · disabled |
| × (aria: «Закрыть») | src/features/directories/nomenclature/CodeCheck.tsx:70 | /directory/nomenclature | только иконка (ghost) | `icon-button ghost dir-transfer-close` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| Очистить | src/features/directories/nomenclature/CodeCheck.tsx:77 | /directory/nomenclature | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Проверить / Проверяем… | src/features/directories/nomenclature/CodeCheck.tsx:78 | /directory/nomenclature | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Копировать отсутствующие / Скопировано | src/features/directories/nomenclature/CodeCheck.tsx:86 | /directory/nomenclature | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | SVG | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Антидемпинг ЕАЭС · N | src/features/directories/nomenclature/NomenclaturePage.tsx:71 | /directory/nomenclature | вторичная-переключатель | `{antiDumpingOpen ? 'secondary active' : 'secondary'}` | 32 | 5px 11px +1px | 8px | #fff; .active: рамка #1e5b3c, фон --tf-green-soft #edf2ee | — | hover · .active (list-page.css:33) · disabled |
| × (aria: «Закрыть») | src/features/directories/nomenclature/NomenclaturePage.tsx:79 | /directory/nomenclature | только иконка (× текстом) | `—` | 24×24 | 0 | **50%** | прозрачная, inherit, opacity .6 | символ | hover rgba(0,0,0,.06), opacity 1 |
| Показать ещё N / Загрузка… | src/features/directories/nomenclature/NomenclaturePage.tsx:125 | /directory/nomenclature | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |

#### Обновление данных — /data-updates (2)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Что изменилось / Скрыть изменения | src/features/dataUpdates/DataUpdatesPage.tsx:314 | /data-updates | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Обновить с сайта ЕЭК / Обновляем… | src/features/dataUpdates/DataUpdatesPage.tsx:349 | /data-updates | вторичная | `secondary` | 32, min-width 184px (DataUpdatesPage.css:24) | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |

#### Общие компоненты (несколько страниц) (8)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| (aria: «Скопировать label») | src/shared/components/CopyCode/CopyButton.tsx:23 | все | только иконка (копировать) | `{copied ? 'copy-btn copied' : 'copy-btn'}` | 26×26 | 0 | 8px | прозрачная, #5b635e, opacity .6 | SVG | hover #f1f3f0, opacity 1 · .copied #1e5b3c · focus-visible offset 1px |
| shown | src/shared/components/CopyCode/CopyCode.tsx:42 | все | код-кнопка (.copy-code) | `{['copy-code', number ? 'number' : '', copied ? 'copied' : '', className].filter(Boolean).join(' ')}` | авто | 1px 4px | 8px | прозрачная, моно .95em/400 | SVG | hover #f1f3f0 · .copied · focus-visible |
| (aria: «Скопировать колонку label») | src/shared/components/CopyCode/CopyColumn.tsx:30 | все | только иконка (копировать) | `{copied ? 'copy-col copied' : 'copy-col'}` | 1.4em × 1.4em | 0 | 8px | прозрачная, #5b635e, opacity .6 | SVG | как .copy-btn |
| (aria: «Закрыть») | src/shared/components/Drawer/Drawer.tsx:32 | все | только иконка | `icon-button drawer-close` | 32×32 | 0 +1px рамка | 8px | #fff, рамка #e3e6e2, иконка --tf-text-2 #4f5752 | SVG | hover рамка #5b635e, фон #f1f3f0 · disabled · focus-visible |
| (aria: «Закрыть») | src/shared/components/Modal/Modal.tsx:32 | все | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | SVG | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| × (aria: «Закрыть») | src/shared/components/PhotoLightbox/PhotoLightbox.tsx:37 | все | только иконка (×) | `image-lightbox-close` | 30×30 | 0 +1px | **50%** | #fff, рамка #e3e6e2, #17201b | символ | **hover проигрывает базе → фон #174a30, текст #a32626** |
| ‹ (aria: «Предыдущая фотография») | src/shared/components/PhotoLightbox/PhotoLightbox.tsx:38 | все | только иконка (стрелка) | `image-gallery-arrow image-gallery-prev` | 38×38 (≤768px: 32) | 0 +1px | **50%** | #fff, рамка #e3e6e2, #1e5b3c, 24px, --tf-shadow-pop | символ | **hover проигрывает базе → фон #174a30 при тексте #1e5b3c** |
| › (aria: «Следующая фотография») | src/shared/components/PhotoLightbox/PhotoLightbox.tsx:46 | все | только иконка (стрелка) | `image-gallery-arrow image-gallery-next` | 38×38 (≤768px: 32) | 0 +1px | **50%** | #fff, рамка #e3e6e2, #1e5b3c, 24px, --tf-shadow-pop | символ | **hover проигрывает базе → фон #174a30 при тексте #1e5b3c** |

#### Переводчик — /translator[/id] (18)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Вернуть | src/features/translator/HistoryDrawer.tsx:33 | /translator[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Удалить | src/features/translator/TranslatorDocumentPage.tsx:263 | /translator[/id] | опасная | `danger` | 32 | 5px 11px +1px | 8px | #fff, рамка #e3e6e2, текст --tf-error #a32626 | — | hover рамка --tf-error-border #f1c9c9, фон --tf-error-bg #fef2f2 · disabled |
| Скачать перевод | src/features/translator/TranslatorDocumentPage.tsx:264 | /translator[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Скачать двуязычный | src/features/translator/TranslatorDocumentPage.tsx:265 | /translator[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Перевести оставшиеся / Перевести | src/features/translator/TranslatorDocumentPage.tsx:266 | /translator[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| × (aria: «Очистить поиск») | src/features/translator/TranslatorDocumentPage.tsx:288 | /translator[/id] | только иконка (ghost .sm) | `icon-button ghost sm` | 28×28 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0 |
| item.label filterCounts[item.value] | src/features/translator/TranslatorDocumentPage.tsx:291 | /translator[/id] | сегмент / вкладка (.dir-seg button) | `{filter === item.value ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| ✓ Подтвердить Ctrl+Enter | src/features/translator/TranslatorDocumentPage.tsx:323 | /translator[/id] | основная (+kbd) | `tr-main` | 32 | 6px 12px | 8px | #1e5b3c / #fff | символ | база |
| Перевести заново / Переводим… | src/features/translator/TranslatorDocumentPage.tsx:324 | /translator[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| История | src/features/translator/TranslatorDocumentPage.tsx:325 | /translator[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| ↑ (aria: «Предыдущий абзац») | src/features/translator/TranslatorDocumentPage.tsx:327 | /translator[/id] | только иконка | `icon-button` | 32×32, глиф 16px (.tr-seg-nav) | 0 +1px рамка | 8px | #fff, рамка #e3e6e2, иконка --tf-text-2 #4f5752 | символ | hover рамка #5b635e, фон #f1f3f0 · disabled · focus-visible |
| ↓ (aria: «Следующий абзац») | src/features/translator/TranslatorDocumentPage.tsx:328 | /translator[/id] | только иконка | `icon-button` | 32×32, глиф 16px (.tr-seg-nav) | 0 +1px рамка | 8px | #fff, рамка #e3e6e2, иконка --tf-text-2 #4f5752 | символ | hover рамка #5b635e, фон #f1f3f0 · disabled · focus-visible |
| × (aria: «Закрыть редактор») | src/features/translator/TranslatorDocumentPage.tsx:329 | /translator[/id] | только иконка | `icon-button` | 32×32, глиф 16px (.tr-seg-nav) | 0 +1px рамка | 8px | #fff, рамка #e3e6e2, иконка --tf-text-2 #4f5752 | символ | hover рамка #5b635e, фон #f1f3f0 · disabled · focus-visible |
| Снять | src/features/translator/TranslatorDocumentPage.tsx:340 | /translator[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b + тень --tf-shadow-1 (.tr-quick) | — | как .secondary |
| ✓ Подтвердить | src/features/translator/TranslatorDocumentPage.tsx:341 | /translator[/id] | вторичная .sm | `secondary sm confirm` | 28 | 4px 11px +1px | 8px | .confirm: фон --tf-ok-bg #eef7f1, рамка #b8d3c1, текст --tf-ok #1c6b43; тень --tf-shadow-1 | символ | hover фон/рамка #1e5b3c, текст #fff (translator.css:123-124) |
| Загрузить документ | src/features/translator/TranslatorPage.tsx:40 | /translator[/id] | основная | `dir-add` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Отмена | src/features/translator/UploadDrawer.tsx:68 | /translator[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Загрузить / Загрузка… | src/features/translator/UploadDrawer.tsx:69 | /translator[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |

#### Сверка экспорта — /export-check (4)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Очистить сверку | src/features/exportCheck/ExportCheckPage.tsx:126 | /export-check | опасная | `danger` | 32 | 5px 11px +1px | 8px | #fff, рамка #e3e6e2, текст --tf-error #a32626 | — | hover рамка --tf-error-border #f1c9c9, фон --tf-error-bg #fef2f2 · disabled |
| × (aria: «Убрать {файл}») | src/features/exportCheck/ExportCheckPage.tsx:148 | /export-check | только иконка (ghost .sm) | `icon-button ghost sm` | 28×28, «×» 20px/400 (.ec-decl .icon-button) | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0 |
| × (aria-label нет) | src/features/exportCheck/ExportCheckPage.tsx:154 | /export-check | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| label counts[value] | src/features/exportCheck/ExportCheckPage.tsx:205 | /export-check | сегмент / вкладка (.dir-seg button) | `{'ec-tab ec-tab-${value}${tab === value ? ' active' : ''}'}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |

#### Сметы — /estimates/goods[/id] (124)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| (aria: «Предыдущая строка») | src/features/goods/agent/AgentPanel.tsx:333 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | SVG | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| (aria: «Следующая строка») | src/features/goods/agent/AgentPanel.tsx:336 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | SVG | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| Начать заново | src/features/goods/agent/AgentPanel.tsx:344 | /estimates/goods[/id] | пункт меню (.ag-menu-list) | `—` | 34 | 0 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled текст #5b635e |
| Остановить подбор | src/features/goods/agent/AgentPanel.tsx:345 | /estimates/goods[/id] | пункт меню (.ag-menu-list) | `—` | 34 | 0 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled текст #5b635e |
| Записать код строки в базу решений / ✓ Код строки в базе решений | src/features/goods/agent/AgentPanel.tsx:346 | /estimates/goods[/id] | пункт меню (.ag-menu-list) | `—` | 34 | 0 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled текст #5b635e |
| (aria: «Закрыть») | src/features/goods/agent/AgentPanel.tsx:351 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | SVG | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| Добавить фото | src/features/goods/agent/AgentPanel.tsx:376 | /estimates/goods[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Подобрать код | src/features/goods/agent/AgentPanel.tsx:377 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | SVG | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Подобрать код / Всё равно подобрать заново | src/features/goods/agent/AgentPanel.tsx:385 | /estimates/goods[/id] | основная ↔ вторичная (по условию) | `{skippedByBase ? 'secondary' : undefined}` | 32 | 6px 12px / 5px 11px | 8px | #1e5b3c ↔ #fff | SVG | hover · disabled .45 · focus-visible |
| (aria: «Отправить») | src/features/goods/agent/AgentPanel.tsx:407 | /estimates/goods[/id] | только иконка (основная) | `ag-send` | 32×32 | 0 | 8px | #1e5b3c / #fff | SVG | база |
| Ход подбора N шагов ▾/▴ | src/features/goods/agent/AgentSteps.tsx:75 | /estimates/goods[/id] | текстовая-раскрывашка | `ag-steps-toggle` | авто | 8px 0 0 | 8px | прозрачная, #4f5752 13/500 | символ | hover #17201b · disabled opacity 1 |
| (aria: «Открыть фото записи базы крупно») | src/features/goods/agent/BaseCard.tsx:42 | /estimates/goods[/id] | фото-миниатюра | `ag-photo ag-thumb` | 44×44 (ag-thumb) / по фото | 0 | 8px | none | SVG | **hover фона нет → #174a30 под фото** · focus-visible |
| Применить код и наименование / Применить код | src/features/goods/agent/BaseCard.tsx:55 | /estimates/goods[/id] | основная .sm | `sm` | **26** (4+18+4, без рамки) | 4px 12px | 8px | #1e5b3c / #fff | — | hover #174a30 · disabled .45 · focus-visible |
| только код | src/features/goods/agent/BaseCard.tsx:56 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Применить наименование | src/features/goods/agent/BaseCard.tsx:57 | /estimates/goods[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| {Код / Наименование…} / Скопировано | src/features/goods/agent/CopyAnswer.tsx:27 | /estimates/goods[/id] | вторичная-копия (.copy-answer button) | `{copied === kind ? 'copied' : undefined}` | 30 | 0 12px +1px | 8px | #fff, рамка #e3e6e2, #4f5752 12/500 | SVG | hover · .copied рамка/текст #1e5b3c · focus-visible offset 1px |
| Документы для ввоза | src/features/goods/agent/DocumentsAnswer.tsx:20 | /estimates/goods[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| (фото; aria: «Открыть фото товара N крупно») | src/features/goods/agent/ItemCard.tsx:16 | /estimates/goods[/id] | фото-миниатюра | `ag-photo` | 44×44 (ag-thumb) / по фото | 0 | 8px | none | SVG | **hover фона нет → #174a30 под фото** · focus-visible |
| Добавить фото | src/features/goods/agent/ItemCard.tsx:17 | /estimates/goods[/id] | плитка «добавить» | `ag-add-photo` | 64×84 | 4px | 8px | фон --tf-bg #f6f7f5, пунктир 1.5px #e3e6e2, 12/500 | SVG | hover рамка #1e5b3c, фон #edf2ee |
| Применить наименование / Перевожу… | src/features/goods/agent/ResultCard.tsx:68 | /estimates/goods[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Применить код | src/features/goods/agent/ResultCard.tsx:110 | /estimates/goods[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Применить код / Подтвердить код | src/features/goods/agent/ResultCard.tsx:136 | /estimates/goods[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| {1/2/3 или ✓/⚠} {название шага} {счётчик} | src/features/goods/calculator/CalculatorStepper.tsx:36 | /estimates/goods[/id] | шаг (.est-steps button) | `{step === value ? 'active' : done ? 'done' : unfinished ? 'unfinished' : undefined}` | 34 (compact 30) | 0 16px 0 8px (compact 0 12px 0 6px) | 8px | прозрачная, #5b635e 12/600; .active #edf2ee / #1e5b3c | символ | hover #edf2ee · disabled цвет #626a65, opacity 1 |
| Отменить | src/features/goods/calculator/CodeNotice.tsx:19 | /estimates/goods[/id] | текстовая на тёмном тосте | `code-notice-undo` | 30 | 0 12px | 8px | прозрачная, **#a8dcbd** 600 | — | hover rgba(255,255,255,.12) |
| × (aria: «Закрыть уведомление») | src/features/goods/calculator/CodeNotice.tsx:20 | /estimates/goods[/id] | только иконка (× текстом) | `code-notice-close` | 30 | 0 8px | 8px | прозрачная, 16px/400 | символ | hover rgba(255,255,255,.12) |
| × (aria: «Закрыть сообщение») | src/features/goods/calculator/GoodsCalculator.tsx:395 | /estimates/goods[/id] | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| ✦ Подобрать цены / Оцениваем товары… / Подбираем… N | src/features/goods/components/BudgetTool/BudgetTool.tsx:103 | /estimates/goods[/id] | основная/вторичная (split) | `{primary ? 'budget-run' : 'secondary budget-run'}` | 32 | 6px 12px | 8px 0 0 8px | #1e5b3c или #fff | — | hover · disabled .45 · focus-visible |
| (aria: «Другие способы подбора цен») | src/features/goods/components/BudgetTool/BudgetTool.tsx:106 | /estimates/goods[/id] | только иконка (split) | `{[primary ? '' : 'secondary', 'budget-caret', open ? 'open' : ''].filter(Boolean).join(' ')}` | 32×30 | 0 | 0 8px 8px 0 | как соседняя | SVG | hover · disabled .45 · focus-visible |
| Меньше кассы | src/features/goods/components/BudgetTool/BudgetTool.tsx:114 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{!over ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Больше кассы | src/features/goods/components/BudgetTool/BudgetTool.tsx:115 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{over ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| 2 | src/features/goods/components/BudgetTool/BudgetTool.tsx:130 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{twoDecimals ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| 4 | src/features/goods/components/BudgetTool/BudgetTool.tsx:131 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{!twoDecimals ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Сбросить к умолчанию | src/features/goods/components/BudgetTool/BudgetTool.tsx:135 | /estimates/goods[/id] | текстовая | `button-link budget-gap-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Математический подбор | src/features/goods/components/BudgetTool/BudgetTool.tsx:136 | /estimates/goods[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Отменить подбор цен | src/features/goods/components/BudgetTool/BudgetTool.tsx:139 | /estimates/goods[/id] | пункт меню (.budget-settings-item) | `budget-settings-item` | 36 | 8px 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled .55 |
| Вернуть цены из файла | src/features/goods/components/BudgetTool/BudgetTool.tsx:140 | /estimates/goods[/id] | пункт меню (.budget-settings-item) | `budget-settings-item` | 36 | 8px 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled .55 |
| (фото; aria: «Открыть фото») | src/features/goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:91 | /estimates/goods[/id] | фото-миниатюра | `—` | по фото | 0 | 8px / 4px | рамка #e3e6e2 | SVG | hover рамка #1e5b3c |
| Отмена | src/features/goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:97 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Применить {код} | src/features/goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:98 | /estimates/goods[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| option.label | src/features/goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:103 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{mode === option.value ? 'active' : ''}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Посмотреть в «other.label» | src/features/goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:124 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сбросить поиск | src/features/goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:125 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| {код} {наименование} {путь} {ставка} | src/features/goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:131 | /estimates/goods[/id] | строка-выбор (.dp-item) | `{index === active ? 'dp-item active' : 'dp-item'}` | min 48 | 8px 12px +1px | 8px | #fff, 13/400; .active рамка #1e5b3c, фон #edf2ee | — | hover фон --tf-bg #f6f7f5 |
| × (aria: «Закрыть список смет») | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.tsx:45 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| Новая смета | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.tsx:48 | /estimates/goods[/id] | вторичная | `secondary es-create` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | SVG | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| × (aria: «Удалить смету {имя}») | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.tsx:77 | /estimates/goods[/id] | только иконка (ghost .sm .danger) | `icon-button ghost sm danger es-remove` | 28×28 | 0 | 8px | прозрачная, иконка --tf-error #a32626 | символ | hover фон #f1f3f0 (es-remove: появляется при наведении на строку) |
| Сметы N | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.tsx:86 | /estimates/goods[/id] | кнопка рельса (.es-rail-button) | `es-rail-button` | ≈48 (8+иконка+4+11+8) | 8px 0 | 8px | прозрачная, #4f5752 11px/600 | SVG | hover #f1f3f0 · open #edf2ee |
| + (aria: «Новая смета») | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.tsx:91 | /estimates/goods[/id] | только иконка | `icon-button` | 32×32 | 0 +1px рамка | 8px | #fff, рамка #e3e6e2, иконка --tf-text-2 #4f5752 | символ | hover рамка #5b635e, фон #f1f3f0 · disabled · focus-visible |
| {поле} (сейчас: {колонка}) | src/features/goods/components/ImportStep/ColumnFieldMenu.tsx:57 | /estimates/goods[/id] | пункт меню (.xp-menu button) | `{chosen === field.value ? 'active' : undefined}` | min 32 | 6px 12px | 8px | прозрачная, #17201b 13/500; .active #edf2ee 600 | — | **hover проигрывает базе → #174a30** (ColumnFieldMenu.css:5) |
| Не использовать | src/features/goods/components/ImportStep/ColumnFieldMenu.tsx:65 | /estimates/goods[/id] | пункт меню (.xp-menu button) | `{!chosen ? 'active' : undefined}` | min 32 | 6px 12px | 8px | прозрачная, #17201b 13/500; .active #edf2ee 600 | — | **hover проигрывает базе → #174a30** (ColumnFieldMenu.css:5) |
| Данные | src/features/goods/components/ImportStep/ColumnFieldMenu.tsx:71 | /estimates/goods[/id] | пункт меню-группа | `{inGroup ? 'xp-menu-group has-chosen' : 'xp-menu-group'}` | min 32 | 6px 12px | 8px | прозрачная; has-chosen #1e5b3c 600 | SVG | **hover → #174a30 (база)** |
| заполните строки вручную | src/features/goods/components/ImportStep/ImportStep.tsx:57 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| + Строка вручную | src/features/goods/components/ImportStep/ImportStep.tsx:75 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Применить и перейти к проверке → | src/features/goods/components/ImportStep/ImportStep.tsx:76 | /estimates/goods[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Изменить | src/features/goods/components/ImportStep/ImportStep.tsx:130 | /estimates/goods[/id] | вторичная-зелёная (.rv-params-edit) | `{open ? 'rv-params-edit open' : 'rv-params-edit'}` | 30 (в .rv-pline 28) | 0 12px +1px | 8px | #fff, рамка #e3e6e2, текст #1e5b3c 12/600 | SVG | hover/open рамка #1e5b3c, фон #edf2ee |
| value.name | src/features/goods/components/ImportStep/ImportStep.tsx:140 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{value.name === sheet ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Перечитать | src/features/goods/components/ImportStep/ImportStep.tsx:156 | /estimates/goods[/id] | основная .sm | `sm` | **26** (4+18+4, без рамки) | 4px 12px | 8px | #1e5b3c / #fff | — | hover #174a30 · disabled .45 · focus-visible |
| label | src/features/goods/components/ResultStep/AntiDumpingChooser.tsx:97 | /estimates/goods[/id] | чип-статус (.dump-choose) | `{'dump-choose ${tone}'}` | ≈19 (1+15.6+1+2) | 1px 6px +1px | **4px** | тон: ask #fff3d6/#7a4e00, on #fef2f2/#a32626, off #5b635e | SVG | hover рамка currentColor |
| {страна} {производитель} NN % | src/features/goods/components/ResultStep/AntiDumpingChooser.tsx:106 | /estimates/goods[/id] | пункт меню (.dump-menu button) | `{selected === option.key ? 'active' : undefined}` | ≈32 (6+20+6) | 6px 8px | 8px | прозрачная, #17201b **11px**/500; .active #edf2ee, #1e5b3c | — | **hover --xl-hover проигрывает базе → #174a30** (AntiDumpingChooser.css:16) |
| Не начислять | src/features/goods/components/ResultStep/AntiDumpingChooser.tsx:113 | /estimates/goods[/id] | пункт меню-кнопка (.dump-menu footer) | `{selected === NO_ANTIDUMPING ? 'active' : undefined}` | ≈30 (4+20+4+2) | 4px 12px +1px | 8px | прозрачная, рамка #e3e6e2, #4f5752 11px/600 | — | hover → #174a30 (база) · .active рамка #1e5b3c |
| Как по стране | src/features/goods/components/ResultStep/AntiDumpingChooser.tsx:114 | /estimates/goods[/id] | пункт меню-кнопка (.dump-menu footer) | `—` | ≈30 (4+20+4+2) | 4px 12px +1px | 8px | прозрачная, рамка #e3e6e2, #4f5752 11px/600 | — | hover → #174a30 (база) · .active рамка #1e5b3c |
| Перейти к проверке строк | src/features/goods/components/ResultStep/CalculationErrors.tsx:30 | /estimates/goods[/id] | основная .sm | `sm` | **26** (4+18+4, без рамки) | 4px 12px | 8px | #1e5b3c / #fff | — | hover #174a30 · disabled .45 · focus-visible |
| Подобрать цены | src/features/goods/components/ResultStep/CalculationErrors.tsx:32 | /estimates/goods[/id] | вторичная .sm | `secondary sm` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| № part.label | src/features/goods/components/ResultStep/CalculationErrors.tsx:38 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Показать / Скрыть | src/features/goods/components/ResultStep/CalculationErrors.tsx:48 | /estimates/goods[/id] | текстовая | `button-link rs-problem-toggle` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| (aria: «Закрыть сверку по ИТП») | src/features/goods/components/ResultStep/ItpCalculator.tsx:43 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | SVG | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| Сравнить с СУР | src/features/goods/components/ResultStep/ResultMenu.tsx:43 | /estimates/goods[/id] | пункт меню (.rs-menu-item) | `rs-menu-item` | 36 (8+20+8) | 8px 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled opacity .55 |
| Сверка по ИТП / · задана | src/features/goods/components/ResultStep/ResultMenu.tsx:44 | /estimates/goods[/id] | пункт меню (.rs-menu-item) | `rs-menu-item` | 36 (8+20+8) | 8px 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled opacity .55 |
| Сохранить / Сохраняем… | src/features/goods/components/ResultStep/ResultStep.tsx:378 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Экспорт в Excel / Готовим файл… | src/features/goods/components/ResultStep/ResultStep.tsx:379 | /estimates/goods[/id] | основная ↔ вторичная (по условию) | `{noPrices \|\| notCalculated ? 'secondary' : undefined}` | 32 | 6px 12px / 5px 11px | 8px | #1e5b3c ↔ #fff | SVG | hover · disabled .45 · focus-visible |
| {фильтр} N | src/features/goods/components/ResultStep/ResultStep.tsx:401 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{filter === tab.value ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| ±{сумма} KZT | src/features/goods/components/ResultStep/ResultSummary.tsx:81 | /estimates/goods[/id] | текстовая | `button-link rs-sum-diff` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Показать все строки | src/features/goods/components/ResultStep/ResultTable.tsx:117 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| (aria: «Предыдущая строка») | src/features/goods/components/ResultStep/RowPanel.tsx:79 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | — | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| (aria: «Следующая строка») | src/features/goods/components/ResultStep/RowPanel.tsx:80 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | — | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| (aria: «Закрыть панель строки») | src/features/goods/components/ResultStep/RowPanel.tsx:81 | /estimates/goods[/id] | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | — | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| ✦ Подбор кода ИИ | src/features/goods/components/ResultStep/RowPanel.tsx:88 | /estimates/goods[/id] | вторичная .sm | `secondary sm rp-agent` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Сменить | src/features/goods/components/ResultStep/RowPanel.tsx:89 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| Указать код | src/features/goods/components/ResultStep/RowPanel.tsx:95 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| ✦ Подобрать ИИ | src/features/goods/components/ResultStep/RowPanel.tsx:96 | /estimates/goods[/id] | вторичная | `secondary rp-agent` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Как в смете | src/features/goods/components/ResultStep/SirCompareModal.tsx:125 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{order === 'smeta' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| По разнице | src/features/goods/components/ResultStep/SirCompareModal.tsx:126 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{order === 'diff' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Нетто | src/features/goods/components/ResultStep/SirControls.tsx:29 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{weight !== 'gross' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Брутто | src/features/goods/components/ResultStep/SirControls.tsx:30 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{weight === 'gross' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| 0 / −10 / −20 … | src/features/goods/components/ResultStep/SirControls.tsx:37 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{active ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| По инвойсу | src/features/goods/components/ResultStep/SirControls.tsx:81 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{mode === 'invoice' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| По СУР | src/features/goods/components/ResultStep/SirControls.tsx:82 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{mode === 'sir' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Изменить параметры | src/features/goods/components/ReviewStep/ParamChips.tsx:132 | /estimates/goods[/id] | вторичная-зелёная (.rv-params-edit) | `{menuOpen ? 'rv-params-edit open' : 'rv-params-edit'}` | 30 (в .rv-pline 28) | 0 12px +1px | 8px | #fff, рамка #e3e6e2, текст #1e5b3c 12/600 | SVG | hover/open рамка #1e5b3c, фон #edf2ee |
| Сегодня | src/features/goods/components/ReviewStep/ParamChips.tsx:142 | /estimates/goods[/id] | вторичная .sm | `secondary sm rv-param-link` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| НБРК / … | src/features/goods/components/ReviewStep/ParamChips.tsx:150 | /estimates/goods[/id] | вторичная .sm | `{usdRateNotice && params.usdKzt ? 'secondary sm rv-param-link active' : 'secondary sm rv-param-link'}` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary · .active: текст #5b635e 500 (ReviewStep.css:89) |
| label | src/features/goods/components/ReviewStep/ParamChips.tsx:159 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{params.deliveryMode === mode ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| label count | src/features/goods/components/ReviewStep/ReviewStep.tsx:307 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{filter === value ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| + Строка | src/features/goods/components/ReviewStep/ReviewStep.tsx:315 | /estimates/goods[/id] | пункт меню (.rv-menu-item) | `rv-menu-item` | 36 | 8px 12px | 8px | прозрачная, #17201b 13/500 | символ | hover #f1f3f0 · disabled .5 |
| Подробно | src/features/goods/components/ReviewStep/ReviewStep.tsx:323 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{density === 'full' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Компактно | src/features/goods/components/ReviewStep/ReviewStep.tsx:324 | /estimates/goods[/id] | сегмент / вкладка (.dir-seg button) | `{density === 'compact' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Очистить смету… | src/features/goods/components/ReviewStep/ReviewStep.tsx:327 | /estimates/goods[/id] | пункт меню (.rv-menu-item) | `rv-menu-item danger` | 36 | 8px 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 · disabled .5 |
| Сохранить | src/features/goods/components/ReviewStep/ReviewStep.tsx:341 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Рассчитать / Считаем… → | src/features/goods/components/ReviewStep/ReviewStep.tsx:342 | /estimates/goods[/id] | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Сменить код | src/features/goods/components/ReviewStep/ReviewStep.tsx:349 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| В базу решений | src/features/goods/components/ReviewStep/ReviewStep.tsx:350 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Исключить | src/features/goods/components/ReviewStep/ReviewStep.tsx:351 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Включить | src/features/goods/components/ReviewStep/ReviewStep.tsx:352 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Удалить | src/features/goods/components/ReviewStep/ReviewStep.tsx:353 | /estimates/goods[/id] | опасная | `danger` | 32 | 5px 11px +1px | 8px | #fff, рамка #e3e6e2, текст --tf-error #a32626 | — | hover рамка --tf-error-border #f1c9c9, фон --tf-error-bg #fef2f2 · disabled |
| Снять выбор | src/features/goods/components/ReviewStep/ReviewStep.tsx:354 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| chip.label · chip.rows | src/features/goods/components/ReviewStep/ReviewStep.tsx:364 | /estimates/goods[/id] | чип-фильтр (.rv-pchip) | `{['rv-pchip ${chip.tone}', filter === 'type:${chip.type}' ? 'active' : ''].filter(Boolean).join(' ')}` | 28 | 0 12px +1px | **999px** | тона error #fef2f2/#a32626, warn #fff3d6/#7a4e00, neutral #f1f3f0/#4f5752; 12/500 | — | hover filter brightness(.97) · .active inset 1.5px |
| Код от ИИ · counts.ai | src/features/goods/components/ReviewStep/ReviewStep.tsx:367 | /estimates/goods[/id] | чип-фильтр (.rv-pchip) | `{filter === 'ai' ? 'rv-pchip neutral active' : 'rv-pchip neutral'}` | 28 | 0 12px +1px | **999px** | тона error #fef2f2/#a32626, warn #fff3d6/#7a4e00, neutral #f1f3f0/#4f5752; 12/500 | — | hover filter brightness(.97) · .active inset 1.5px |
| F8 | src/features/goods/components/ReviewStep/ReviewStep.tsx:369 | /estimates/goods[/id] | вторичная .sm | `secondary sm rv-next` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | SVG | как .secondary |
| Подобрать коды ИИ (N) | src/features/goods/components/ReviewStep/ReviewStep.tsx:377 | /estimates/goods[/id] | вторичная .sm | `secondary sm rv-ai-batch` | 28 | 4px 11px +1px | 8px | #fff / #e3e6e2 / #17201b | — | как .secondary |
| Вернуть | src/features/goods/components/ReviewStep/ReviewStep.tsx:388 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| (aria: «Закрыть сообщение») | src/features/goods/components/ReviewStep/ReviewStep.tsx:389 | /estimates/goods[/id] | только иконка (ghost .sm) | `icon-button ghost sm rv-undo-close` | 28×28 | 0 | 8px | прозрачная, иконка #4f5752 | SVG | hover фон #f1f3f0 |
| Показать все строки | src/features/goods/components/ReviewStep/ReviewStep.tsx:393 | /estimates/goods[/id] | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| ‹ (aria: «Предыдущее фото») | src/features/goods/components/RowPhotos/RowPhotos.tsx:85 | /estimates/goods[/id] | только иконка (стрелка фото) | `rp-nav prev` | 42×42 | 0 | **50%** | rgba(255,255,255,.14), #fff, 24px | символ | hover rgba(255,255,255,.3) |
| › (aria: «Следующее фото») | src/features/goods/components/RowPhotos/RowPhotos.tsx:86 | /estimates/goods[/id] | только иконка (стрелка фото) | `rp-nav next` | 42×42 | 0 | **50%** | rgba(255,255,255,.14), #fff, 24px | символ | hover rgba(255,255,255,.3) |
| × (aria: «Закрыть») | src/features/goods/components/RowPhotos/RowPhotos.tsx:97 | /estimates/goods[/id] | только иконка | `icon-button` | 32×32 | 0 +1px рамка | 8px | #fff, рамка #e3e6e2, иконка --tf-text-2 #4f5752 | символ | hover рамка #5b635e, фон #f1f3f0 · disabled · focus-visible |
| (фото; «главное») | src/features/goods/components/RowPhotos/RowPhotos.tsx:103 | /estimates/goods[/id] | фото-миниатюра | `{at === current ? 'rp-thumb active' : 'rp-thumb'}` | 1:1 | 0, рамка 2px | 8px | рамка прозрачная + тень 1px #e3e6e2; .active рамка #1e5b3c | SVG | hover тень #b8d3c1 |
| ★ Сделать главным миниатюра строки и первое фото для подбора кода | src/features/goods/components/RowPhotos/RowPhotos.tsx:110 | /estimates/goods[/id] | пункт действия (.rp-action) | `rp-action` | авто (8+текст+8) | 8px 12px | 8px | прозрачная, #17201b 12/600 (delete: #a32626) | символ | hover #edf2ee (delete #fef2f2) · disabled .45 |
| ⇄ Перенести в другую строку если фото попало не к тому товару | src/features/goods/components/RowPhotos/RowPhotos.tsx:115 | /estimates/goods[/id] | пункт действия (.rp-action) | `rp-action` | авто (8+текст+8) | 8px 12px | 8px | прозрачная, #17201b 12/600 (delete: #a32626) | символ | hover #edf2ee (delete #fef2f2) · disabled .45 |
| {N} {миниатюра} {строка} {N фото / полно} | src/features/goods/components/RowPhotos/RowPhotos.tsx:125 | /estimates/goods[/id] | пункт списка (.rp-targets) | `—` | авто | 6px 8px | **0** | прозрачная, #17201b 11px/500 | SVG | hover #edf2ee · disabled .45 |
| Удалить | src/features/goods/components/RowPhotos/RowPhotos.tsx:142 | /estimates/goods[/id] | опасная | `danger` | 32 | 5px 11px +1px | 8px | #fff, рамка #e3e6e2, текст --tf-error #a32626 | — | hover рамка --tf-error-border #f1c9c9, фон --tf-error-bg #fef2f2 · disabled |
| Отмена | src/features/goods/components/RowPhotos/RowPhotos.tsx:143 | /estimates/goods[/id] | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| 🗑 Удалить фото | src/features/goods/components/RowPhotos/RowPhotos.tsx:146 | /estimates/goods[/id] | пункт действия (.rp-action) | `rp-action delete` | авто (8+текст+8) | 8px 12px | 8px | прозрачная, #17201b 12/600 (delete: #a32626) | символ | hover #edf2ee (delete #fef2f2) · disabled .45 |
| × (aria-label нет) | src/features/goods/GoodsEstimatesPage.tsx:122 | /estimates/goods[/id] | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| Сохранить / Сохраняем… | src/features/goods/GoodsEstimatesPage.tsx:136 | /estimates/goods[/id] | вторичная | `secondary` | **33** (min-height 33px, GoodsCalculator.css:15) | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| + Создать смету | src/features/goods/GoodsEstimatesPage.tsx:149 | /estimates/goods[/id] | основная | `es-empty-create` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |

#### Сотрудники — /employees (14)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| + Добавить сотрудника | src/features/employees/EmployeesPage.tsx:114 | /employees | основная | `dir-add` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| × (aria-label нет) | src/features/employees/EmployeesPage.tsx:115 | /employees | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| × (aria-label нет) | src/features/employees/EmployeesPage.tsx:116 | /employees | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| Отмена | src/features/employees/EmployeesPage.tsx:119 | /employees | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Добавить / Сохраняем… | src/features/employees/EmployeesPage.tsx:120 | /employees | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| employee.estimateCount | src/features/employees/EmployeesPage.tsx:154 | /employees | чип-счётчик (.emp-count) | `emp-count` | 30 | 0 12px +1px | **999px** | #fff, рамка --tf-muted #5b635e, #1e5b3c 12/600 | — | hover рамка #1e5b3c, фон #edf2ee · disabled рамка #e3e6e2, opacity 1 |
| Сохранить | src/features/employees/EmployeesPage.tsx:161 | /employees | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Отмена | src/features/employees/EmployeesPage.tsx:162 | /employees | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сохранить | src/features/employees/EmployeesPage.tsx:167 | /employees | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Отмена | src/features/employees/EmployeesPage.tsx:168 | /employees | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Изменить | src/features/employees/EmployeesPage.tsx:171 | /employees | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сменить пароль | src/features/employees/EmployeesPage.tsx:172 | /employees | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Заблокировать / Разблокировать | src/features/employees/EmployeesPage.tsx:173 | /employees | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Удалить | src/features/employees/EmployeesPage.tsx:174 | /employees | опасная | `danger` | 32 | 5px 11px +1px | 8px | #fff, рамка #e3e6e2, текст --tf-error #a32626 | — | hover рамка --tf-error-border #f1c9c9, фон --tf-error-bg #fef2f2 · disabled |

#### Справочник товаров — /directory/products (12)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Закрыть | src/features/directories/components/DirectoryPanel.tsx:31 | /directory/products | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Отмена | src/features/directories/components/DirectoryPanel.tsx:35 | /directory/products | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сохранить / Сохраняем… | src/features/directories/components/DirectoryPanel.tsx:36 | /directory/products | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| option.label | src/features/directories/components/DirectoryToolbar.tsx:20 | /directory/products | сегмент / вкладка (.dir-seg button) | `{status === option.value ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| (aria: «Изменить «…»») | src/features/directories/components/RowActions.tsx:7 | /directory/products | только иконка (.dir-act) | `dir-act` | 28×28 | 0 | 8px | прозрачная, иконка --tf-faint #626a65 | SVG | hover #f1f3f0 / danger: #fef2f2, #a32626 |
| (aria: «Копировать «…»») | src/features/directories/components/RowActions.tsx:8 | /directory/products | только иконка (.dir-act) | `dir-act` | 28×28 | 0 | 8px | прозрачная, иконка --tf-faint #626a65 | SVG | hover #f1f3f0 / danger: #fef2f2, #a32626 |
| (aria: «Вернуть из архива «…»») | src/features/directories/components/RowActions.tsx:10 | /directory/products | только иконка (.dir-act) | `dir-act` | 28×28 | 0 | 8px | прозрачная, иконка --tf-faint #626a65 | SVG | hover #f1f3f0 / danger: #fef2f2, #a32626 |
| (aria: «В архив «…»») | src/features/directories/components/RowActions.tsx:11 | /directory/products | только иконка (.dir-act) | `dir-act danger` | 28×28 | 0 | 8px | прозрачная, иконка --tf-faint #626a65 | SVG | hover #f1f3f0 / danger: #fef2f2, #a32626 |
| Требует проверки | src/features/directories/components/StatusToggle.tsx:7 | /directory/products | сегмент / вкладка (.dir-seg button) | `{value === 'needs_review' ? 'active review' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Проверено | src/features/directories/components/StatusToggle.tsx:8 | /directory/products | сегмент / вкладка (.dir-seg button) | `{value === 'operator_verified' ? 'active verified' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| + Добавить товар | src/features/directories/products/ProductDirectoryPage.tsx:75 | /directory/products | основная | `dir-add` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | символ | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| × (aria-label нет) | src/features/directories/products/ProductDirectoryPage.tsx:78 | /directory/products | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |

#### Справочники / обновление данных (общие панели) (7)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Выгрузить / Выгружаем… | src/features/directories/components/DirectoryTransfer.tsx:58 | /directory/*, /data-updates | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Загрузить | src/features/directories/components/DirectoryTransfer.tsx:61 | /directory/*, /data-updates | вторичная-переключатель | `{open ? 'secondary active' : 'secondary'}` | 32 | 5px 11px +1px | 8px | #fff; .active: рамка #1e5b3c, фон --tf-green-soft #edf2ee | — | hover · .active (list-page.css:33) · disabled |
| × (aria: «Закрыть») | src/features/directories/components/DirectoryTransfer.tsx:69 | /directory/*, /data-updates | только иконка (ghost) | `icon-button ghost dir-transfer-close` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| Удалить | src/features/directories/riskIndicators/RiskIndicatorsPanel.tsx:22 | /directory/*, /data-updates | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |
| СУР · N | src/features/directories/riskIndicators/RiskIndicatorsPanel.tsx:47 | /directory/*, /data-updates | вторичная-переключатель | `{open ? 'secondary active' : 'secondary'}` | 32 | 5px 11px +1px | 8px | #fff; .active: рамка #1e5b3c, фон --tf-green-soft #edf2ee | — | hover · .active (list-page.css:33) · disabled |
| × (aria: «Закрыть») | src/features/directories/riskIndicators/RiskIndicatorsPanel.tsx:56 | /directory/*, /data-updates | только иконка (ghost) | `icon-button ghost dir-transfer-close` | 32×32 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0, иконка #17201b · disabled · focus-visible |
| Профили / Скрыть профили | src/features/directories/riskIndicators/RiskIndicatorsPanel.tsx:115 | /directory/*, /data-updates | текстовая | `button-link` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |

#### ТРОИС — /directory/trademarks (1)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Показать ещё | src/features/directories/trademarks/TrademarksPage.tsx:83 | /directory/trademarks | текстовая | `button-link tm-more` | по строке (line-height: inherit) | 0 | — (фона нет) | без фона, --tf-green #1e5b3c, 500, размер inherit | — | hover underline · disabled --tf-faint #626a65 · focus-visible |

#### Утильсбор — /util-fee (10)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Один товар | src/features/utilFee/UtilFeePage.tsx:102 | /util-fee | сегмент / вкладка (.dir-seg button) | `{mode === 'one' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| Таблица из Excel | src/features/utilFee/UtilFeePage.tsx:104 | /util-fee | сегмент / вкладка (.dir-seg button) | `{mode === 'table' ? 'active' : undefined}` | 26 | 0 12px | 8px | прозрачная, --tf-text-2 #4f5752 13/500; .active: #fff, 600, --tf-shadow-1 | — | hover rgba(255,255,255,.6) · .active · disabled .45 (база) |
| × (aria-label нет) | src/features/utilFee/UtilFeePage.tsx:107 | /util-fee | только иконка (× текстом) | `—` | ≈16 (16px, line-height 1) | 0 4px | 8px | прозрачная, color inherit | символ | hover opacity .7 (app-shell.css:46) |
| {группа} п. {N} | src/features/utilFee/UtilFeePage.tsx:164 | /util-fee | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| × (aria: «Удалить строку») | src/features/utilFee/UtilFeePage.tsx:198 | /util-fee | только иконка (ghost .sm) | `icon-button ghost sm` | 28×28 | 0 | 8px | прозрачная, иконка #4f5752 | символ | hover фон #f1f3f0 |
| + Ещё материал | src/features/utilFee/UtilFeePage.tsx:201 | /util-fee | вторичная | `secondary uf-add` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| {категория} коэф. N | src/features/utilFee/UtilFeePage.tsx:213 | /util-fee | радио-кнопка (.uf-options) | `{chosen ? 'active' : undefined}` | min 34 | 6px 12px | 8px | прозрачная, #17201b 13/400; .active #edf2ee 600 | — | hover #f1f3f0 · focus-visible outline −2px |
| Раскрыть все / Свернуть все | src/features/utilFee/UtilFeePage.tsx:271 | /util-fee | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| (aria: «Раскрыть / Свернуть раздел N») | src/features/utilFee/UtilFeePage.tsx:295 | /util-fee | только иконка (ghost .sm) | `icon-button ghost sm uf-chevron` | 28×28 | 0 | 8px | прозрачная, иконка #4f5752 | SVG | hover фон #f1f3f0 |
| Очистить таблицу | src/features/utilFee/UtilFeeRows.tsx:111 | /util-fee | опасная | `danger` | 32 | 5px 11px +1px | 8px | #fff, рамка #e3e6e2, текст --tf-error #a32626 | — | hover рамка --tf-error-border #f1c9c9, фон --tf-error-bg #fef2f2 · disabled |

#### Шапка (все страницы) (9)

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| bookIconСправочник | src/shared/components/AppHeader/AppHeader.tsx:101 | все (шапка) | вторичная-копия (шапка) | `app-header-hints` | **36** | 0 12px +1px | 8px | #fff, рамка #e3e6e2, #4f5752 13/600 | — | hover рамка #5b635e, фон #f1f3f0, #17201b |
| Выйти | src/shared/components/AppHeader/AppHeader.tsx:111 | все (шапка) | пункт меню | `app-header-logout` | 36 (8+20+8) | 8px 12px | 8px | прозрачная, #17201b 13/500 | — | hover #f1f3f0 |
| Отмена | src/shared/components/AppHeader/HintsPanel.tsx:51 | все (шапка) | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Сохранить / Сохраняем… | src/shared/components/AppHeader/HintsPanel.tsx:51 | все (шапка) | основная | `—` | 32 | 6px 12px | 8px | --tf-green #1e5b3c / #fff | — | hover --tf-green-hover #174a30 · disabled .45 · focus-visible |
| Изменить | src/shared/components/AppHeader/HintsPanel.tsx:52 | все (шапка) | вторичная | `secondary` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | — | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| Удалить | src/shared/components/AppHeader/HintsPanel.tsx:62 | все (шапка) | текстовая опасная | `button-link hints-remove` | по строке | 0 | — | без фона, --tf-error #a32626 | — | hover underline |
| + Добавить категорию | src/shared/components/AppHeader/HintsPanel.tsx:66 | все (шапка) | вторичная | `secondary hints-add` | 32 | 5px 11px +1px рамка | 8px | #fff, рамка --tf-border #e3e6e2, текст --tf-text #17201b | символ | hover рамка --tf-muted #5b635e, фон --tf-chip #f1f3f0 · disabled · focus-visible |
| value nameOf(value) | src/shared/components/AppHeader/RatesConverter.tsx:49 | все (шапка) | поле-выпадашка | `{open ? 'cur-select-button open' : 'cur-select-button'}` | 36 | 0 8px +1px | 8px | #fff, рамка #e3e6e2, #17201b 13 | SVG | hover/open рамка #5b635e |
| ⇅ (aria: «Поменять валюты местами») | src/shared/components/AppHeader/RatesConverter.tsx:104 | все (шапка) | только иконка (⇅) | `cur-swap` | 36 × по ряду | 0 +1px | 8px | #fff, рамка #e3e6e2, 14px | символ | hover рамка #5b635e, фон #f1f3f0 |

### 2.2. Не `<button>`, но выглядят как кнопка

| Текст | Файл / компонент | Страница | Тип | Классы | Высота | Отступы | Скругление | Цвета | Иконка | Состояния |
|---|---|---|---|---|---|---|---|---|---|---|
| Выбрать .xlsx / Другой файл / Читаем… | src/features/ceramics/components/BaseImport.tsx:120 (`<label>`) | /ceramics/base | вторичная (label) | `secondary cer-file-button` | 32 (height) | 5px 11px (.secondary) | **0** — скругление не задано (ceramics.css:47) | #fff / #17201b, рамка #e3e6e2; шрифт 13px, вес 600 от `label` | — | hover .secondary; **фокуса нет** |
| Заменить файл / Читаем… | src/features/ceramics/components/MatchTab.tsx:196 (`<label>`) | /ceramics | вторичная (label) | `secondary cer-file-button` | 32 | 5px 11px | **0** | как выше | — | hover; фокуса нет |
| Выбрать Excel (.xlsx) | src/features/decisions/DecisionImport.tsx:172 (`<label>`) | /decisions | вторичная (label) | `secondary dc-file` | 32 (5+20+5+2) | 5px 11px | 8px (decisions.css:62) | #fff / #17201b | — | hover .secondary; фокуса нет |
| Выбрать фото | src/features/decisions/DecisionManual.tsx:69 (`<label>`) | /decisions | вторичная (label) | `secondary dc-file` | 32 | 5px 11px | 8px | #fff / #17201b | — | hover; фокуса нет |
| Заменить файл / Обработка… | src/features/goods/components/ImportStep/ImportStep.tsx:74 (`<label>`) | /estimates/goods | вторичная (label) | `secondary im-replace` | 32 | 5px 11px | 8px (ImportStep.css:41) | #fff / #17201b | — | hover; `:focus-within` outline 2px #1e5b3c (ImportStep.css:43) |
| Выбрать файл / Обработка… | src/features/goods/components/ImportStep/ImportStep.tsx:161 (`<label>`) | /estimates/goods | вторичная .sm (label) | `secondary sm im-replace` | 28 (line-height 18, ImportStep.css:42) | 4px 11px | 8px | #fff / #17201b | — | hover; focus-within |
| Другой инвойс | src/features/nct/InvoiceImport.tsx:93 (`<label>`) | /nct | вторичная (label) | `secondary nct-file` | 32 (height) | 5px 11px (padding 0 12px из nct.css:185 проигрывает .secondary) | 8px | #fff / #17201b | — | focus-within outline 2px **--tf-focus-ring rgba(30,91,60,.2)** (nct.css:186) |
| Загрузить шаблон НКТ / Загрузка… | src/features/nct/SettingsDrawer.tsx:68 (`<label>`) | /nct | вторичная (label) | `secondary nct-file` + `disabled` | 32 | 5px 11px | 8px | #fff / #17201b | — | `.disabled` opacity **.6**, cursor default (nct.css:187) |
| Выбрать .xlsx / Загружаем… | src/features/directories/components/DirectoryTransfer.tsx:73 (`<label>`) | /directory/*, /data-updates | основная (label) | `dir-transfer-file` (+`busy`) | 32 | 0 12px | 8px | #1e5b3c / #fff, 13/600 | — | hover #174a30; `.busy` opacity **.7**, cursor progress (DirectoryTransfer.css:17-19); **фокуса нет** |
| Загрузить PDF или Excel | src/features/directories/kzList/KzListPanel.tsx:63 (`<label>`) | /data-updates | вторичная-копия (label) | `kz-file` (+`disabled`) | 32 | 0 12px, min-width 128px (184px в .du-action) | 8px | #fff, рамка #e3e6e2, текст **#4f5752** | — | hover фон #f1f3f0 **без смены рамки**; `.disabled` opacity .7, cursor progress (KzListPanel.css:2-4); фокуса нет |
| (label) из props | src/features/dataUpdates/DataUpdatesPage.tsx:76 (`<label>`) | /data-updates | вторичная-копия (label) | `kz-file` | 32 | 0 12px | 8px | как `.kz-file` | — | как `.kz-file` |
| Загрузить .xlsx | src/features/directories/riskIndicators/RiskIndicatorsPanel.tsx:118 (`<label>`) | /directory/nomenclature, /data-updates | вторичная-копия (label) | `kz-file` | 32 | 0 12px | 8px | как `.kz-file` | — | как `.kz-file` |
| Excel для проверки | src/features/directories/kzList/KzListPanel.tsx:59 (`<label>`) | /data-updates | текстовая (label) | `du-file-link` | по строке | 0 | — | без фона, **#5b635e 12px/400, пунктирное подчёркивание** (DataUpdatesPage.css:31) | — | hover #1e5b3c, сплошное подчёркивание; `.disabled` opacity .7 |
| (скрепка) «Добавить фото (JPG, PNG)» | src/features/home/ReferenceChat/ReferenceChat.tsx:388 (`<label>`) | / | только иконка (label) | `rc-attach` | **34×34** | 0 | 8px | прозрачная, #4f5752 | SVG 18px | hover фон #f1f3f0, иконка #1e5b3c; focus-within outline 2px #1e5b3c, offset 1px (ReferenceChat.css:175-177) |
| 1. Инвойс Excel / 2. Экспортные PDF | src/features/exportCheck/ExportCheckPage.tsx:129, :135 (`<label>`) | /export-check | зона загрузки | `ec-drop` | min 66 (заполнено: 7px 14px) | 12px 16px | 8px | #fff, пунктир 1.5px #e3e6e2 | — | hover/focus-within рамка #1e5b3c, фон #edf2ee (ExportCheckPage.css:15-27) |
| зона «Перетащите файл» | src/shared/components/DropZone/DropZone.tsx:33 | /ceramics, /estimates/goods, /nct, /translator | зона загрузки | `drop-zone` (+`compact`) | min 360 (compact 170) | 40px 24px | — | пунктир 1.5px --tf-border-strong #8a918c | SVG 22px | hover/dragging рамка #1e5b3c; focus-within outline --tf-focus-ring; `.busy` cursor progress |
| «Ещё действия» (⋯) | src/features/goods/agent/AgentPanel.tsx:340 (`<summary>`) | /estimates/goods | только иконка (ghost) | `icon-button ghost` | 32×32 | 0 | 8px (agent.css:44) | прозрачная | SVG | `[open]` фон #f1f3f0; focus-visible (agent.css:46) |
| «Ещё действия» | src/features/goods/components/ResultStep/ResultMenu.tsx:38 (`<summary>`) | /estimates/goods | только иконка | `icon-button` | 32×32 | 0 | 8px (ResultStep.css:17) | #fff, рамка #e3e6e2 | SVG | hover .icon-button |
| «Ещё действия» | src/features/goods/components/ReviewStep/ReviewStep.tsx:311 (`<summary>`) | /estimates/goods | только иконка | `icon-button` | 32×32 | 0 | 8px (ReviewStep.css:18) | #fff, рамка #e3e6e2 | SVG | hover .icon-button |
| ← Все документы | src/features/translator/TranslatorDocumentPage.tsx:259 (`<Link>`) | /translator/id | вторичная (ссылка) | `secondary tr-back` | 32 (height, translator.css:19) | 5px 11px | 8px | #fff / #17201b | символ ← | hover .secondary |
| Нет перевода — щёлкните… | src/features/translator/TranslatorDocumentPage.tsx:333 (`div role="button"`) | /translator/id | другое (ячейка-редактор) | `tr-seg-target editable` | авто | — | — | — | — | — |

### 2.3. Кнопки в обход базового набора

Классы, которые сами заново собирают вид кнопки (сбрасывают `background`/`border`/`padding` у `button` или рисуют свою рамку и размер). Специфичность указана там, где из-за неё правило не срабатывает.

| Класс | Файл CSS:строка | Высота | padding | Скругление | Цвета | Состояния | Чем отличается от базы |
|---|---|---|---|---|---|---|---|
| `.dir-seg button` (36 кнопок) | src/shared/styles/list-page.css:45-47 (контейнер :44) | **26** | 0 12px | 8px | прозрачная, #4f5752 13/**500**; `.active` #fff, 600, `--tf-shadow-1` | hover rgba(255,255,255,.6); active; disabled — база .45 | Сегментный переключатель: 26px, вес 500, без рамки. Копия для `<a>` — `.cer-tabs a`, src/features/ceramics/ceramics.css:16-18 |
| `.banner button` (14 шт., «×» текстом) | src/shared/styles/app-shell.css:36-46 | ≈16 (16px, line-height 1) | 0 4px | 8px (от button) | прозрачная, color inherit | hover opacity .7 | Своя кнопка закрытия; в 13 из 14 мест нет `aria-label` |
| `.password-toggle` | src/features/auth/auth.css:16-26 | 28 (4+20+4) | 4px 6px | 8px | прозрачная, #5b635e **11px** | hover #1e5b3c | Текстовая кнопка внутри поля, 11px |
| `.cer-chip` | src/features/ceramics/ceramics.css:119-122 | 28 | 0 12px +1px | **999px** | #fff, рамка #e3e6e2, #4f5752 **11px**/600; active рамка #1e5b3c, фон #edf2ee, текст #1e5b3c | hover #f1f3f0 (0,3,0) | Чип-«таблетка» |
| `.rv-pchip` | src/features/goods/components/ReviewStep/ReviewStep.css:104-110 | 28 | 0 12px +1px | **999px** | error #fef2f2/#a32626/#f1c9c9; warn #fff3d6/#7a4e00/#f0d58a; neutral #f1f3f0/#4f5752/#e3e6e2; **12px/500** | hover `filter: brightness(.97)`; active `inset 0 0 0 1.5px` | Другой чип: 12/500, а у `.cer-chip` 11/600 |
| `.emp-count` | src/features/employees/employees.css:30-32 | **30** | 0 12px +1px | **999px** | #fff, рамка **#5b635e**, текст #1e5b3c 12/600 | hover рамка #1e5b3c, фон #edf2ee; disabled рамка #e3e6e2, **opacity 1** | Третий вид чипа, 30px |
| `.rc .rc-steps > button` | src/features/home/ReferenceChat/ReferenceChat.css:94-96 | 30 (4+20+4+2) | 4px 12px +1px | **999px** | #fff, рамка #e3e6e2, #4f5752 12/600 | hover #f1f3f0; disabled opacity 1 | Четвёртый вид чипа |
| `.rv-params-edit` | src/features/goods/components/ReviewStep/ReviewStep.css:51-54, :163 | **30** (в `.rv-pline` 28) | 0 12px +1px (в .rv-pline 0 8px, рамка прозрачная) | 8px | #fff, рамка #e3e6e2, **текст #1e5b3c** 12/600 | hover/open рамка #1e5b3c, фон #edf2ee | Вторичная с зелёным текстом, 30px |
| `.copy-answer button` | src/shared/components/CopyCode/CopyCode.css:28-32 | **30** | 0 12px +1px | 8px | #fff, рамка #e3e6e2, #4f5752 **12/500** | hover рамка #5b635e, фон #f1f3f0; `.copied` рамка/текст #1e5b3c; focus-visible offset **1px** | Копия `.secondary`, но 30px, 12/500 |
| `.rc-game-open` | src/features/home/ReferenceChat/ReferenceChat.css:216-217 | ≈28 (4 + 18 + 4 + 2) | 4px 12px +1px | 8px | #fff, рамка #e3e6e2, #5b635e 12px | **`:hover` (0,2,0) проигрывает базе → фон #174a30 при тексте #17201b** | Копия `.secondary.sm` с поломанным hover |
| `.nct-page .nct-crumb` | src/features/nct/nct.css:8-10 | 28 | 0 10px 0 6px +1px | 8px | #fff, рамка #e3e6e2, #4f5752 12/500, line-height 26px | hover рамка #b8d3c1, фон #edf2ee, текст #1e5b3c; transition .15s ease-out | Копия `.secondary.sm` с зелёным hover |
| `.nct-menu-button` | src/features/nct/nct.css:101-103 | 32 | задано `padding-right: 30px` | 8px | `background: #fff url(стрелка)` | `[aria-expanded]` рамка #5b635e | **Специфичность (0,1,0) = `.secondary` из base.css, base подключается позже → padding-right 30px и SVG-стрелка перекрываются `.secondary { padding; background }`** |
| `.app-header .app-header-hints` | src/shared/components/AppHeader/AppHeader.css:99-102 | **36** | 0 12px +1px (≤560px: 0 8px) | 8px | #fff, рамка #e3e6e2, #4f5752 13/600 | hover рамка #5b635e, фон #f1f3f0, #17201b | Копия `.secondary`, но 36px |
| `.app-header .cur-select-button` | AppHeader.css:155-159 | **36** | 0 8px +1px | 8px | #fff, рамка #e3e6e2, #17201b 13px | hover/open рамка #5b635e | Поле-выпадашка на `<button>` |
| `.cur-swap` | AppHeader.css:94-95 | 36 × высота ряда | 0 +1px | 8px | #fff, рамка #e3e6e2, **14px** | hover как .secondary | Копия `.icon-button` 36px |
| `.code-notice button` (+`-undo`, `-close`) | src/features/goods/calculator/GoodsCalculator.css:49-53 | **30** | 0 12px (close: 0 8px) | 8px | прозрачная на тёмном тосте; undo **#a8dcbd** (захардкожен, не токен); close 16px/400 | hover rgba(255,255,255,.12); `.failed` hover #fef2f2 | Кнопки тоста |
| `.est-steps button` | GoodsCalculator.css:19-38, 58-63 | **34** (compact **30**) | 0 16px 0 8px (compact 0 12px 0 6px) | 8px | прозрачная, #5b635e 12/600 (compact #4f5752 13/500); active #edf2ee / #1e5b3c | hover #edf2ee (compact #f1f3f0); disabled #626a65, opacity 1 | Шаги сметы |
| `.estimate-bar-fields button` | GoodsCalculator.css:15 | **min 33** | — | — | — | — | Единственная кнопка 33px (GoodsEstimatesPage.tsx:136) |
| `.rc .rc-send` | src/features/home/ReferenceChat/ReferenceChat.css:181-182 | **34×34** | 0 | 8px | #1e5b3c / #fff | hover #174a30 | Копия основной; та же кнопка в агенте `.ag-compose .ag-send` — **32×32** (src/features/goods/agent/agent.css:207) |
| `.nct-page .nct-delete` | src/features/nct/nct.css:104-106 | **36×36** | 0 | 8px | прозрачная (ghost), #5b635e, иконка 17px | hover #fef2f2, #a32626 | `.icon-button.ghost.danger` увеличена до 36 |
| `.dir-table .dir-act` | src/shared/styles/list-page.css:107-110 | 28×28 | 0 | 8px | прозрачная, **#626a65** (при наведении на строку #4f5752) | hover #f1f3f0; danger hover #fef2f2/#a32626 | Повторяет `.icon-button.ghost.sm`, но свой цвет и красный hover |
| `.nct-units .icon-button` | src/features/nct/nct.css:227-228 | 28×28 | 0 | 8px | рамка прозрачная, фон none, #5b635e, иконка 12px | hover — база `.icon-button` (появляется рамка #5b635e) | Делает из `.icon-button` (32) ghost-sm без `.ghost .sm` |
| `button.copy-btn`, `button.copy-col` | src/shared/components/CopyCode/CopyCode.css:16-24 | **26×26** / 1.4em | 0 | 8px | прозрачная, #5b635e, opacity .6 | hover #f1f3f0, opacity 1; `.copied` #1e5b3c; focus-visible offset 1px; cursor copy | Иконка 26px — размера нет в базе |
| `button.copy-code` | CopyCode.css:7-13 | авто | 1px 4px | 8px | прозрачная, моно .95em/400 | hover #f1f3f0; `.copied`; focus-visible offset 1px | Код, который копируется по клику |
| `.image-gallery-arrow` | src/shared/components/PhotoLightbox/PhotoLightbox.css:4-22, :41 | **38×38** (≤768px 32) | 0 +1px | **50%** | #fff, рамка #e3e6e2, текст #1e5b3c 24px, `--tf-shadow-pop` | **`:hover` (0,2,0) проигрывает → фон #174a30, стрелка #1e5b3c почти не видна** | Круглая |
| `.image-lightbox-close` | PhotoLightbox.css:79-…, :36 | **30×30** | 0 +1px | **50%** | #fff, рамка #e3e6e2, #17201b | **hover: фон #174a30 (база) + текст #a32626** | Круглая |
| `.rp-card .rp-nav` | src/features/goods/components/RowPhotos/RowPhotos.css:14-17 | **42×42** | 0 | **50%** | rgba(255,255,255,.14), #fff, 24px | hover rgba(255,255,255,.3) (0,3,0 — срабатывает) | Третий вид стрелок у фото |
| `.nom-note button` | src/features/directories/nomenclature/nomenclature.css:5-6 | **24×24** | 0 | **50%** | прозрачная, inherit, opacity .6, 14px | hover rgba(0,0,0,.06) | Ещё один «×» |
| `.rc .rc-attachment button` | ReferenceChat.css:172 | **20×20** | 0, рамка 2px #fff | **50%** | фон #4f5752, #fff, 12px | **hover не задан → #174a30** | «×» на фото |
| `.rc .rc-share-current li button` | ReferenceChat.css:233-234 | **22×22** | 0 | **50%** | прозрачная, #5b635e, 14px | hover rgba(255,255,255,.7), #a32626 | «×» у сотрудника |
| `.rc-game-close` | ReferenceChat.css:214-215 | **24×24** | 0 | 8px | none, #5b635e | **`:hover` (0,2,0) проигрывает → #174a30** | Иконка 24px |
| `.dump-table .dump-codes button` (+`.dump-codes-more`, `.heading`) | src/features/directories/nomenclature/nomenclature.css:69-72 | ≈19 | 1px 6px +1px | **5px** (захардкожено) | #fff, рамка #e3e6e2, моно 11px; heading пунктир, #7a4e00; more рамка 0, #1e5b3c 600 | hover рамка #1e5b3c, фон #edf2ee | Чип-код |
| `button.dump-choose` | src/features/goods/components/ResultStep/AntiDumpingChooser.css:2-6 | ≈19 | 1px 6px +1px | **4px** (`--tf-radius-sm`) | ask #fff3d6/#7a4e00/#f0d58a; on #fef2f2/#a32626/#f1c9c9; off #5b635e; 12/600, line-height 1.3 | hover рамка currentColor | Чип-статус |
| `.nct-cell` / `.nct-picker` | src/features/nct/nct.css:75-84 | **26** | 0 6px (picker 0 26px 0 6px) +1px | **4px** | прозрачная; picker SVG-стрелка | hover рамка #e3e6e2, фон #fff; focus рамка #1e5b3c + outline rgba(30,91,60,.2); disabled opacity 1 | Кнопка в виде ячейки таблицы |
| `.nct-table th .nct-head-menu` | nct.css:88-90 | **24** | 0 22px 0 6px | **6px** (захардкожено) | прозрачная + SVG-стрелка | hover/expanded #f1f3f0; disabled opacity 1 | Выпадашка в шапке таблицы |
| `.ag-panel .ag-add-photo` | src/features/goods/agent/agent.css:68-69 | **64 × 84** | 4px | 8px | фон --tf-bg #f6f7f5, пунктир 1.5px #e3e6e2, #4f5752 12/500 | hover рамка #1e5b3c, фон #edf2ee | Плитка |
| `.es-sidebar .es-rail-button` | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.css:18-21, :69 | ≈48, width 48 | 8px 0 | 8px | прозрачная, #4f5752 11/600; бейдж #1e5b3c | hover #f1f3f0; open #edf2ee | Кнопка рельса |
| `.budget-split button.budget-run` / `.budget-caret` | src/features/goods/components/BudgetTool/BudgetTool.css:17-19 | 32 | caret 0, width 30px | 8px 0 0 8px / 0 8px 8px 0 | основная или вторичная; разделитель rgba(255,255,255,.3) | база | Split-кнопка — единственная |
| `.ag-steps button.ag-steps-toggle` | agent.css:99-101 | авто | 8px 0 0 | 8px | прозрачная, #4f5752 13/500 | hover #17201b; disabled opacity 1 | Текстовая раскрывашка |
| `.tr-page .tr-quick button.confirm` | src/features/translator/translator.css:122-124 | 28 (secondary sm) | 4px 11px | 8px | фон `--tf-ok-bg` #eef7f1, рамка #b8d3c1, текст `--tf-ok` #1c6b43; тень `--tf-shadow-1` | hover фон и рамка #1e5b3c, текст #fff | Вторичная «зелёная» — такой нет в базе |
| **Пункты меню** на `<button>` (8 разных реализаций): `.ag-menu-list button` agent.css:49-51; `.xp-menu button` ColumnFieldMenu.css:4-13; `.dump-menu button` AntiDumpingChooser.css:15-24; `.rs-menu-item` ResultStep.css:43-45; `.rv-menu-item` ReviewStep.css:121-124; `.budget-settings-item` BudgetTool.css:45-47; `.app-header-logout` AppHeader.css:61-71, :142; `.nct-picker-menu > button` / `.nct-oktru-search li button` / `.nct-unit-menu button` nct.css:116-131, 234-237 | — | **34 / min 32 / ≈32 / 36 / 36 / 36 / 36 / min 34** | 0 12px / 6px 12px / 6px 8px / 8px 12px ×4 / 6px 10px | 8px; в НКТ **6px** | прозрачная; шрифт 13/500, в `.dump-menu` **11px**/500, в НКТ 13/**400** | disabled: `.ag-menu-list` только цвет (+ .45 от базы), `.rs-menu-item`/`.budget-settings-item` opacity **.55**, `.rv-menu-item` **.5**; **hover проигрывает базе (→ #174a30) у `.xp-menu` и `.dump-menu` (ничья (0,2,1)) и у `.nct-unit-menu` (hover не задан)**; НКТ: `outline: none` на focus-visible | Один и тот же «пункт меню» сделан 8 раз с разными высотой, отступами, скруглением и прозрачностью disabled |
| Другие пункты-списки: `.uf-options button` utilFee.css:172-180; `.rp-card button.rp-action` RowPhotos.css:39-47; `.rp-targets li button` RowPhotos.css:53-55; `.rc-history li > button` ReferenceChat.css:22-23; `.rc-nav button` ReferenceChat.css:53-58; `.dp-list .dp-item` DirectoryPickerModal.css:38-52 | — | min 34 / авто / авто / авто / авто / min 48 | 6px 12px / 8px 12px / 6px 8px / 8px 32px 8px 12px / 4px / 8px 12px | 8px; `.rp-targets` **0** | прозрачная; active #edf2ee | hover #f1f3f0 или #edf2ee или --tf-bg #f6f7f5 (dp-item) | Разные фоны hover у похожих списков |
| **Фото-миниатюры** на `<button>`: `.cer-thumb` ceramics.css:92-95 (**4 × `!important`**); `.dc-table button.dc-thumb` decisions.css:33-34; `.dc-photos button.dc-photo` decisions.css:88, 114; `.ag-photo`/`.ag-thumb` agent.css:118, 212-214; `.rp-card button.rp-thumb` RowPhotos.css:31-33; `.alog-photos button` agentLog.css:69-70; `.dp-photos button` DirectoryPickerModal.css:11-12; `.rc .rc-user-photos button` ReferenceChat.css:78 | — | 30 / авто / 120 / 44 / 1:1 / авто / 34 / 84 | 0 | 8px; `dc-thumb` **4px**; `rc-user-photos` **12px** | фон #f1f3f0 / none / #fff | hover рамка #1e5b3c (dc-photo, alog, dp) или тень #b8d3c1 (rp-thumb) или scale 1.06 (cer-thumb); у `.ag-photo`, `.dc-thumb`, `.rc-user-photos` hover-фон не сброшен → #174a30 под фото | 8 реализаций одной «кликабельной миниатюры» |
| **Кнопки-label для файла** (см. 2.2): `.cer-file-button` ceramics.css:45-47; `.dc-file` decisions.css:62-63; `.im-replace` ImportStep.css:41-44; `.nct-file` nct.css:176, 185-187; `.dir-transfer-file` DirectoryTransfer.css:17-20; `.kz-file` KzListPanel.css:2-5; `.du-file-link` DataUpdatesPage.css:31-34; `.rc-attach` ReferenceChat.css:175-178 | — | 32 / 32 / 32 (sm 28) / 32 / 32 / 32 / по строке / 34 | 5px 11px ×4 / 0 12px ×2 | **0** (cer-file-button) / 8px | вторичная ×4, основная ×1 (`.dir-transfer-file`), своя вторичная ×1 (`.kz-file`: текст #4f5752, hover без рамки), ссылка ×1 | фокус: outline #1e5b3c (im-replace, rc-attach), outline rgba(30,91,60,.2) (nct-file), **нет вообще** (cer-file-button, dc-file, dir-transfer-file, kz-file, du-file-link); занято: opacity .6 (nct-file), .7 (dir-transfer-file, kz-file, du-file-link) | 8 разных способов сделать кнопку выбора файла |

Классы-модификаторы, которые только раскладывают базовую кнопку (`display:inline-flex; gap`) и не меняют её вид: `.dir-add` (list-page.css:30), `.es-create` (EstimatesSidebar.css:32; комментарий в :30 называет «Новая смета» главной, а в EstimatesSidebar.tsx:48 у неё `secondary`), `.rp-agent` (ResultStep.css:228), `.rv-next` (ReviewStep.css:111, 172), `.rc-copy` (ReferenceChat.css:207), `.tr-main` (translator.css:75-76), `.ec-tab` (ExportCheckPage.css:94-97), `.uf-add`, `.hints-add`, `.auth-switch`, `.rc-retry`, `.tm-more`, `.es-empty-create`, `.dc-delete`, `.drawer-close`, `.dir-transfer-close` (16px, DirectoryTransfer.css:13), `.cer-chevron` (16px, ceramics.css:100), `.uf-chevron`, `.es-remove` и `.rc-history-remove` (видны только при наведении на строку).

Ещё одна ловушка каскада: `.nct-confirm { font-size: var(--fs-xs) }` (src/features/nct/nct.css:144) имеет ту же специфичность (0,1,0), что `.button-link { font-size: inherit }` из base.css. Base подключается позже, поэтому 11px не применяется ни к одной из 5 кнопок (NctBatchPage.tsx:325, 333, 335, 337, 339).

### 2.4. Состояния загрузки

| Приём | Где (файл:строка) | Как выглядит |
|---|---|---|
| Текст меняется на «…ем…» + `disabled` (самый частый, 33 места) | «Сохраняем…»: ProductForm.tsx:44, DecisionManual.tsx:63, DirectoryPanel.tsx:36, EmployeesPage.tsx:120, ResultStep.tsx:378, GoodsEstimatesPage.tsx:136, HintsPanel.tsx:51. «Загружаем…»: DecisionImport.tsx:168, DirectoryTransfer.tsx:73. «Обновляем…»: DataUpdatesPage.tsx:349. «Читаем…»: BaseImport.tsx:120, MatchTab.tsx:196. «Входим…» LoginPage.tsx:39, «Создаём…» RegisterPage.tsx:41, «Выгружаем…» DirectoryTransfer.tsx:58, «Проверяем…» CodeCheck.tsx:78, «Считаем…» ReviewStep.tsx:342, «Переводим…» TranslatorDocumentPage.tsx:324, «Готовим файл…» ResultStep.tsx:379 | Подпись меняется, кнопка гаснет до opacity .45 (base.css:108). Ширина кнопки при этом прыгает |
| То же, но существительным (другая форма слова) | «Загрузка…»: BaseImport.tsx:154, NomenclaturePage.tsx:125, UploadDrawer.tsx:69, SettingsDrawer.tsx:73 (label). «Сохранение…» SettingsDrawer.tsx:47, «Обновление…» SettingsDrawer.tsx:75, «Обработка…» ImportStep.tsx:74, :161, InvoiceImport.tsx:108, «Перевод…» Answer.tsx:100, «Проверка идёт…» LegalActsUpdates.tsx:48 | В одном экране НКТ «Сохранение…», рядом в сметах «Сохраняем…»; «Загрузка…» и «Загружаем…» для одного действия |
| Первое лицо | «Перевожу…» ResultCard.tsx:68 | Единственное место от первого лица (рядом «Переводим…», «Перевод…») |
| Только многоточие | ParamChips.tsx:150: «НБРК» → «…» | Кнопка .sm становится кнопкой из одного символа |
| Счётчик прогресса в тексте | BudgetTool.tsx:103-104: «Оцениваем товары…» → «Подбираем… N» | Число растёт в подписи |
| Только `disabled`, подпись не меняется | DecisionDrawer.tsx:97-100, LegalActsUpdates.tsx:131-132, 157-158, AgentPanel.tsx:333-385, NctBatchPage.tsx:221, 325-339, 388-391, ShareDialog.tsx:64-65, TranslatorDocumentPage.tsx:263-266 | Гаснет без объяснения, что идёт работа |
| Label выбора файла: класс `busy` / `disabled` | DirectoryTransfer.tsx:73 (`.busy` opacity .7, cursor progress), KzListPanel.tsx:59, 63 и RiskIndicatorsPanel.tsx:118, DataUpdatesPage.tsx:76 (`.disabled` opacity .7, cursor progress), SettingsDrawer.tsx:68 (`.nct-file.disabled` opacity **.6**, cursor **default**) | Три значения «занято»: .45 (base), .6, .7; курсор not-allowed / progress / default |
| Кнопка превращается в «Стоп» | ReferenceChat.tsx:397/400 (`.rc-send`: «Отправить» ↔ «Остановить», иконка), MatchTab.tsx:198 («Остановить» рядом), AgentPanel.tsx:345 («Остановить подбор» в меню) | Отдельная кнопка или подмена иконки |
| Спиннер | `.goods-spinner` (src/features/goods/goods.css:24-25, 16×16, рамка 2px #e3e6e2, верх #1e5b3c, .8s) — **ни разу не внутри кнопки**: AgentPanel.tsx:371 (текст «Загрузка…»), AgentSteps.tsx:63, DirectoryPickerModal.tsx:108 (в поле поиска) | В кнопках спиннера нет |
| `aria-busy` | ни на одной кнопке; только ResultSummary.tsx:51 (секция итогов) и HomePage.tsx:110 (список-скелет) | Состояние загрузки кнопки не сообщается экранным дикторам |
| Подтверждение после действия | «Скопировано» + `.copied`: CopyAnswer.tsx:27, CopyCode.tsx:42, CopyButton.tsx:23, CopyColumn.tsx:30, CodeCheck.tsx:86, Answer.tsx:99; «✓ Код строки в базе решений» AgentPanel.tsx:346 | Зелёный текст или рамка #1e5b3c |

Прозрачность `disabled` в проекте: **.45** (base.css:108, `.rp-action`, `.rp-targets`), **.5** (`.rv-menu-item`, ReviewStep.css:124), **.55** (`.rs-menu-item` ResultStep.css:45, `.budget-settings-item` BudgetTool.css:47), **.6** (`.nct-file`), **.7** (label `.busy`/`.disabled`), **1** (`.est-steps`, `.emp-count`, `.ag-steps-toggle`, `.rc-steps`, `.nct-cell`, `.nct-head-menu`, `.uf-chevron`: опознаются только по цвету или курсору). `.button-link:disabled` получает и цвет #626a65, и opacity .45 от `button:disabled`, то есть гаснет дважды.

---

## 3. Иконки

Пути — относительно `frontend/`. Строки — по состоянию рабочей копии на 2026-11-12. «Эфф. stroke» — толщина линии на экране: `stroke-width × размер / ширина viewBox`.

### 3.1. Источники и версии

| Источник | Что есть | Версия / примечание |
|---|---|---|
| Библиотеки иконок | **Нет.** В `package.json` только `@tiptap/* 3.31.4`, `jspreadsheet-ce 5.0.4`, `pdfjs-dist 4.10.38`, `react 19.0.0`, `react-dom 19.0.0` | — |
| Свои SVG-компоненты | `src/shared/components/icons.tsx` — 14 иконок (общий объект `base`: 16×16, viewBox `0 0 16 16`, `stroke-width 1.5`, round/round, `currentColor`); `src/shared/components/CopyCode/CopyIcon.tsx` — 1 компонент с двумя состояниями | Используются только 22 файлами; 14 иконок `icons.tsx` в основном на страницах НКТ и в полях поиска |
| Локальные «наборы» иконок внутри фич | `src/features/home/HomePage.tsx:20` — объект `icon` (20×20, viewBox 20, sw 1.6) + 5 компонентов; `src/features/goods/components/ReviewSheet/sheetCells.ts:123` — функция `icon()` (HTML-строка 15×15, viewBox 16, sw 1.6) + 4 иконки; `src/features/goods/components/ResultStep/RowPanel.tsx:39` — `arrow(d)` (16×16, sw 1.7); `src/features/home/ReferenceChat/HistoryList.tsx:20` — `kindPaths` + `KindIcon` | Четыре независимые «мини-системы» с разными размерами и толщинами |
| Инлайн `<svg>` в компонентах | 53 вхождения `<svg>` в 27 файлах `.tsx` (без `icons.tsx` и `CopyIcon.tsx`) + 1 шаблон в `sheetCells.ts` | Размеры 9–32 px, `stroke-width` 1.3 / 1.4 / 1.5 / 1.6 / 1.7 / 1.8 / 1.9 |
| Файлы в `public/` | `tradeflow-c.svg` (viewBox `0 0 512 512`, 817 байт); `tradeflow-c-32.png` (32×32, RGBA, 1 556 байт); `tradeflow-c-192.png` (192×192, RGBA, 8 680 байт) | `index.html:7` — favicon SVG; `index.html:8` — favicon PNG 32×32; `index.html:9` — apple-touch-icon 192; `src/shared/components/AppHeader/AppHeader.tsx:84` — логотип в шапке `<img width=32 height=32>` |
| CSS data-URI SVG (свои) | 6 вхождений, все — один и тот же шеврон вниз 12×12, цвет `#5b635e` зашит хексом | `src/shared/styles/base.css:129`, `:141`; `src/features/goods/components/ImportStep/ExcelPreview.css:40`; `src/features/nct/nct.css:81`, `:88`, `:101` |
| Юникод-глифы и эмодзи как иконки | `×` (30 кнопок закрыть/удалить), `✓`, `✕`, `!`, `⚠`, `↗`, `→`, `←`, `↑`, `↓`, `‹`, `›`, `▾`, `▴`, `✦`, `★`, `⇄`, `🗑`, `•`, `≠`, эмодзи инструментов агента (16–17 шт.), эмодзи статусов керамики | См. 3.2.Г |
| jspreadsheet-ce / jsuites | `jspreadsheet-ce 5.0.4` (`dist/jspreadsheet.css`) и транзитивный `jsuites 5.13.5` (`dist/jsuites.css`) грузятся динамически: `ExcelPreview.tsx:73`, `ReviewSheet.tsx:135` | В `jspreadsheet.css` — 9 data-URI (сортировка, выпадающий список, перетаскивание, фильтр; заливка `gray`/`lightgray`/чёрная, 24×24) и `font-family:'Material icons'` у `.editor .jclose:after` (стр. 423). В `jsuites.css` — 10 правил с `font-family: 'Material Icons'` (jupload, jphoto, jcontextmenu, jmodal, jslider…). **`@font-face` нет ни в одном файле, шрифт Material Icons проект не подключает** (нет в `index.html` и `src`). У пунктов контекстного меню нет `data-icon`, `columnSorting: false` в обеих таблицах (`ExcelPreview.tsx:88`, `ReviewSheet.tsx:149`) — встроенные иконки на экране фактически не видны |

### 3.2. Полный список иконок

#### А. `src/shared/components/icons.tsx` (общее: viewBox `0 0 16 16`, fill `none`, stroke `currentColor`, `stroke-width 1.5`, linecap `round`, linejoin `round`, 16×16 по умолчанию)

| Иконка | Файл:строка | Где используется | Размер на экране | Эфф. stroke | Цвет |
|---|---|---|---|---|---|
| `SearchIcon` (лупа: круг r 4.5, ручка 10.5→13.5) | icons.tsx:4 | Поле поиска `.dir-search` (абсолютно слева 10px): DirectoryToolbar.tsx:16 (справочники), NomenclaturePage.tsx:85, DecisionsPage.tsx:107, TrademarksPage.tsx:60, DocumentsBasePage.tsx:86, LocalActs.tsx:87, ceramics BaseTab.tsx:90, DirectoryPickerModal.tsx:106, EstimatesSidebar.tsx:53, ResultStep.tsx:411, ReviewStep.tsx:379, RowPhotos.tsx:119, TranslatorPage.tsx:44, TranslatorDocumentPage.tsx:286, NctBatchPage.tsx:209, OktruPicker.tsx:114, nct SettingsDrawer.tsx:140 — 17 мест | 16 | 1.5 | `--tf-muted` #5b635e (через `.dir-search`, list-page.css:39) |
| `EditIcon` (карандаш) | icons.tsx:5 | RowActions.tsx:7 — действия строки справочников (`.dir-act` 28×28) | 16 | 1.5 | `--tf-faint` #626a65 → hover `--tf-text-2`/`--tf-text` |
| `CopyIcon` (два листа) | icons.tsx:6 | RowActions.tsx:8 — «Создать копию» | 16 | 1.5 | как выше |
| `ArchiveIcon` (коробка) | icons.tsx:7 | RowActions.tsx:11 | 16 | 1.5 | как выше |
| `RestoreIcon` (стрелка по кругу) | icons.tsx:8 | RowActions.tsx:10 | 16 | 1.5 | как выше |
| `CloseIcon` (× из точек 4,4–12,12) | icons.tsx:9 | Drawer.tsx:32, Modal.tsx:32 (все модалки и выезжающие панели); nct SettingsDrawer.tsx:135 (`.nct-units .icon-button svg` → 12px, nct.css:228) | 16 / 12 | 1.5 / 1.125 | `--tf-text-2` (`.icon-button`) / `--tf-muted` |
| `CheckIcon` (галочка 3.5,8.5→6.5,11.5→12.5,4.5) | icons.tsx:10 | NctBatchPage.tsx:203 (`.nct-toast svg` 14px, nct.css:29), :222 (кнопка «Подтвердить ОКТРУ», 16), :323 (`.nct-confirmed svg` 12px + `stroke-width: 2`, nct.css:143), OktruPicker.tsx:72, :75 (`.nct-picker-menu svg` 14px, `--tf-green`, nct.css:124) | 14 / 16 / 12 / 14 | 1.3125 / 1.5 / **1.5 (sw 2)** / 1.3125 | currentColor / `--tf-green` #1e5b3c |
| `ChevronLeftIcon` | icons.tsx:11 | NctBatchPage.tsx:180, NctPage.tsx:38 — «Назад» (`.nct-crumb svg` 14px, nct.css:10) | 14 | 1.3125 | currentColor |
| `ChevronRightIcon` | icons.tsx:12 | OktruPicker.tsx:78 — «Другой код…» (14px, `--tf-muted`, nct.css:125) | 14 | 1.3125 | `--tf-muted` |
| `UploadIcon` (стрелка вверх в лоток) | icons.tsx:13 | DropZone.tsx:35 — зона загрузки файла (`.drop-zone-icon svg` 22px; compact 18px, DropZone.css:16, :26) | 22 / 18 | 2.0625 / 1.6875 | `--tf-green` |
| `AlertIcon` (треугольник с «!») | icons.tsx:14 | NctBatchPage.tsx:199, :201 (`.nct-warnings .nct-banner svg` 13px, nct.css:26), :377 (ответ НКТ, 16) | 13 / 16 | 1.21875 / 1.5 | currentColor (`--tf-warn-text`/`--tf-error` от плашки) |
| `ExternalIcon` (стрелка из квадрата) | icons.tsx:15 | NctBatchPage.tsx:346 — ссылка NTIN (`.nct-ntin-col svg` 12px, nct.css:153) | 12 | 1.125 | currentColor |
| `DownloadIcon` (стрелка вниз в лоток) | icons.tsx:16 | NctBatchPage.tsx:186 — меню выгрузки (`.nct-menu-button svg` 15px, nct.css:102) | 15 | 1.40625 | currentColor |
| `TrashIcon` (корзина) | icons.tsx:17 | NctBatchPage.tsx:185 — «Удалить партию» (`.nct-delete svg` 17px, nct.css:106) | 17 | 1.59375 | `--tf-text-2` → hover `--tf-error` |

#### Б. `src/shared/components/CopyCode/CopyIcon.tsx` (viewBox `0 0 16 16`, fill `none`, stroke `currentColor`)

| Иконка | Файл:строка | Где используется | Размер | stroke-width (эфф.) | linecap / linejoin |
|---|---|---|---|---|---|
| `CopyIcon` — «два листа» (тот же path, что `icons.tsx:6`) | CopyIcon.tsx:5 | `size` 14 (по умолчанию): CopyButton.tsx:25, CodeCheck.tsx:86 (номенклатура), CopyAnswer.tsx:28 (агент), Answer.tsx:99 (чат на главной); 13: CopyCode.tsx:44 (коды по всему сайту); 12: CopyColumn.tsx:32 (копировать колонку) | 14 / 13 / 12 | 1.4 (1.225 / 1.1375 / 1.05) | **linecap не задан (butt)** / round |
| `CopyIcon` copied — галочка | CopyIcon.tsx:4 | там же, после копирования (зелёная через `.copied`, CopyCode.css:12) | 14 / 13 / 12 | 1.8 (1.575 / 1.4625 / 1.35) | round / round |

#### В. Инлайн SVG и локальные наборы

Если не указано иное: fill `none`, stroke `currentColor`.

| № | Иконка | Файл:строка | Где используется (компонент → страница) | W×H | viewBox | stroke-width (эфф.) | linecap / linejoin | Цвет |
|---|---|---|---|---|---|---|---|---|
| 1 | Шеврон вниз `M3 4.5l3 3 3-3` | src/features/ceramics/components/TypeCombo.tsx:86 | TypeCombo → Керамика (поворот 180° при открытии, ceramics.css:172–173) | 12×12 | 0 0 12 12 | 1.5 (1.5) | round / round | `--tf-muted` |
| 2 | Шеврон вниз (тот же path) | src/features/goods/components/ImportStep/ColumnFieldMenu.tsx:73 | ColumnFieldMenu «Данные» → Смета, шаг «Импорт» | 12×12 | 0 0 12 12 | 1.5 | round / round | `--tf-muted` (ColumnFieldMenu.css:11) |
| 3 | Шеврон вниз (тот же path) | src/features/goods/components/ImportStep/ImportStep.tsx:131 | SourceSettings «Изменить» → Смета, «Импорт» | 12×12 | 0 0 12 12 | 1.5 | round / round | currentColor |
| 4 | Шеврон вниз (тот же path) | src/features/goods/components/ReviewStep/ParamChips.tsx:134 | «Изменить параметры» → Смета, «Проверка» | 12×12 | 0 0 12 12 | 1.5 | round / round | currentColor |
| 5 | Шеврон вниз `M2.5 4l2.5 2.5L7.5 4` (атрибуты на `<path>`) | src/features/goods/components/BudgetTool/BudgetTool.tsx:107 | BudgetRunButton, каретка → Смета, «Результат» | 10×10 | 0 0 10 10 | 1.5 (1.5) | round / round | currentColor |
| 6 | Шеврон вниз (как №5) | src/shared/components/AppHeader/AppHeader.tsx:50 (выводится :95) | Меню разделов в шапке → все страницы | 10×10 | 0 0 10 10 | 1.5 | round / round | currentColor |
| 7 | Шеврон вниз (как №5) | src/shared/components/AppHeader/RatesConverter.tsx:51 | CurrencySelect → шапка, конвертер курсов | 10×10 | 0 0 10 10 | 1.5 | round / round | `--tf-muted` (AppHeader.css:159) |
| 8 | Шеврон вниз (как №5) | src/features/goods/components/ResultStep/AntiDumpingChooser.tsx:98 | Выбор антидемпинга → «Результат» | **9×9** | 0 0 10 10 | 1.5 (1.35) | round / round | currentColor |
| 9 | Шеврон вверх `M4 10l4-4 4 4` | src/features/goods/agent/AgentPanel.tsx:334 | Панель ИИ-агента, «Предыдущая строка» → Смета | 14×14 | 0 0 16 16 | 1.6 (1.4) | round / round | `--tf-text-2` |
| 10 | Шеврон вниз `M4 6l4 4 4-4` | src/features/goods/agent/AgentPanel.tsx:337 | Агент, «Следующая строка» | 14×14 | 0 0 16 16 | 1.6 (1.4) | round / round | `--tf-text-2` |
| 11 | «Ещё» — три точки (r 1.3) | src/features/goods/agent/AgentPanel.tsx:341 | Меню агента `summary.icon-button` | 14×14 | 0 0 16 16 | — (**fill**) | — | fill currentColor |
| 12 | Закрыть × `M4 4l8 8M12 4l-8 8` | src/features/goods/agent/AgentPanel.tsx:352 | Агент, «Закрыть (Esc)» | 14×14 | 0 0 16 16 | 1.6 (1.4) | round / — | `--tf-text-2` |
| 13 | Искра ИИ (4-луч. звезда + малая) | src/features/goods/agent/AgentPanel.tsx:378 | Кнопка «Подобрать» (disabled) | 15×15 | 0 0 16 16 | — (**fill**) | — | fill currentColor |
| 14 | Искра ИИ (как №13) | src/features/goods/agent/AgentPanel.tsx:386 | Кнопка запуска подбора | 15×15 | 0 0 16 16 | — (fill) | — | fill currentColor |
| 15 | Стрелка вверх «Отправить» `M8 13V3M3.5 7.5L8 3l4.5 4.5` | src/features/goods/agent/AgentPanel.tsx:408 | `.ag-send` 32×32 | 16×16 | 0 0 16 16 | 1.6 (1.6) | round / round | #fff на `--tf-green` |
| 16 | Круг с × «ошибка» (r 6.5) | src/features/goods/agent/AgentSteps.tsx:64 | CheckIcon(state=fail) → чек-лист агента | 16×16 | 0 0 16 16 | 1.6 | round / — | `--tf-error` (agent.css:86) |
| 17 | Пунктирный круг «не было» (dasharray 2 2) | src/features/goods/agent/AgentSteps.tsx:65 | CheckIcon(state=idle) | 16×16 | 0 0 16 16 | **1.4** | — / — | `--tf-faint` (agent.css:88) |
| 18 | Круг с галочкой «готово» | src/features/goods/agent/AgentSteps.tsx:66 | CheckIcon(state=done) | 16×16 | 0 0 16 16 | 1.6 | round / round | `--tf-green` (agent.css:85) |
| 19 | Плюс `M8 4.5v7M4.5 8h7` | src/features/goods/agent/ItemCard.tsx:18 | `.ag-add-photo` «Добавить фото» (84×64, пунктир) | 18×18 | 0 0 16 16 | 1.4 (1.575) | round / — | `--tf-text-2` → hover `--tf-green` |
| 20 | Инфо «i» в круге (r 6.3, точка r .4 fill) | src/features/decisions/DecisionsPage.tsx:150 | Дисклеймер → База решений | 14×14 | 0 0 16 16 | 1.4 (1.225) | round / — | currentColor + fill точки |
| 21 | Инфо (как №20) | src/features/directories/nomenclature/NomenclaturePage.tsx:130 | Дисклеймер → Номенклатура | 14×14 | 0 0 16 16 | 1.4 (1.225) | round / — | то же |
| 22 | Инфо (как №20) | src/features/directories/products/ProductDirectoryPage.tsx:112 | Дисклеймер → Справочник товаров | 14×14 | 0 0 16 16 | 1.4 (1.225) | round / — | то же |
| 23 | Инфо (как №20) | src/features/goods/calculator/GoodsCalculator.tsx:480 | Дисклеймер → Смета | 14×14 | 0 0 16 16 | 1.4 (1.225) | round / — | то же |
| 24 | Инфо (как №20) | src/features/utilFee/UtilFeePage.tsx:230 | Дисклеймер → Утильсбор | 14×14 | 0 0 16 16 | 1.4 (1.225) | round / — | то же |
| 25 | Таблица (пустой список смет) | src/features/goods/GoodsEstimatesPage.tsx:141 | `.es-empty-icon` → Сметы, пустое состояние | **32×32** | **0 0 24 24** | 1.5 (**2.0**) | round / round | `--tf-green` (GoodsEstimatesPage.css:14) |
| 26 | Искра ИИ (другой path: 1.3/3.7, малая звезда 12.8 / 1.6–1.7) | src/features/goods/components/BudgetTool/BudgetTool.tsx:70 (выводится :104) | «Подобрать цены ИИ» → «Результат» | 15×15 | 0 0 16 16 | — (fill) | — | fill currentColor |
| 27 | Плюс `M7 2.5v9M2.5 7h9` | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.tsx:49 | «Новая смета» в списке смет | 14×14 | **0 0 14 14** | **1.8** (1.8) | round / — | currentColor |
| 28 | Список/гамбургер (3 линии) | src/features/goods/components/EstimatesSidebar/EstimatesSidebar.tsx:87 | `.es-rail-button` «Сметы» (48 wide) | 18×18 | **0 0 18 18** | 1.7 (1.7) | round / — | `--tf-text-2` |
| 29 | Закрыть × `M4.5 4.5l7 7M11.5 4.5l-7 7` | src/features/goods/components/ResultStep/ItpCalculator.tsx:43 | «Закрыть сверку по ИТП» | 16×16 | 0 0 16 16 | 1.6 (1.6) | round / — | `--tf-text-2` |
| 30 | «Ещё» три точки | src/features/goods/components/ResultStep/ResultMenu.tsx:39 | Меню «Результат» | **16×16** | 0 0 16 16 | — (fill) | — | fill currentColor |
| 31 | Скачать (стрелка вниз + линия) `M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10` | src/features/goods/components/ResultStep/ResultStep.tsx:380 | Кнопка выгрузки → «Результат» | 16×16 | 0 0 16 16 | 1.6 | round / round | currentColor |
| 32 | `StateIcon` (ok-галочка / bad «!» / warn «?» / off «–» / todo точка) | src/features/goods/components/ResultStep/ResultTable.tsx:24 | ResultTable.tsx:136 (на кружке `.rs-state`), ResultStep.tsx:406–407 (сводка, без кружка) | 12×12 | **0 0 12 12** | **1.8** (1.8) | round / round | currentColor, точки — fill |
| 33 | `arrow()` вверх `M4 10l4-4 4 4` | src/features/goods/components/ResultStep/RowPanel.tsx:39 → :79 | Панель строки «Предыдущая строка» → «Результат» | 16×16 | 0 0 16 16 | **1.7** | round / round | `--tf-text-2` |
| 34 | `arrow()` вниз `M4 6l4 4 4-4` | RowPanel.tsx:39 → :80 | «Следующая строка» | 16×16 | 0 0 16 16 | 1.7 | round / round | `--tf-text-2` |
| 35 | `arrow()` закрыть × `M4.5 4.5l7 7…` | RowPanel.tsx:39 → :81 | «Закрыть панель строки» | 16×16 | 0 0 16 16 | 1.7 | round / round | `--tf-text-2` |
| 36 | «Ещё» три точки | src/features/goods/components/ReviewStep/ReviewStep.tsx:312 | Меню «Проверка» | 16×16 | 0 0 16 16 | — (fill) | — | fill currentColor |
| 37 | Стрелка вниз `M8 3v10M3.5 8.5 8 13l4.5-4.5` | src/features/goods/components/ReviewStep/ReviewStep.tsx:370 | «Следующая проблема (F8)» | 14×14 | 0 0 16 16 | 1.6 (1.4) | round / round | currentColor |
| 38 | Закрыть × `M4.5 4.5l7 7…` | src/features/goods/components/ReviewStep/ReviewStep.tsx:389 | Тост «Строка удалена» | 14×14 | 0 0 16 16 | 1.6 (1.4) | round / — | `--tf-text-2` |
| 39 | `PlusIcon` | src/features/home/HomePage.tsx:21 (выводится :82) | Плитка «Новая смета» → Главная | 20×20 | **0 0 20 20** | 1.6 (1.6) | round / round | #fff на плашке |
| 40 | `CodesIcon` (лист со строками) | src/features/home/HomePage.tsx:22 (:85) | «Номенклатура ТН ВЭД» | 20×20 | 0 0 20 20 | 1.6 | round / round | `--tf-green` |
| 41 | `UtilFeeIcon` (калькулятор) | src/features/home/HomePage.tsx:23 (:88) | «Утильсбор» | 20×20 | 0 0 20 20 | 1.6 | round / round | `--tf-green` |
| 42 | `CheckIcon` (галочка + две строки) — **одноимённый** с `icons.tsx:10` | src/features/home/HomePage.tsx:24 (:91) | «Сверка экспортной» | 20×20 | 0 0 20 20 | 1.6 | round / round | `--tf-green` |
| 43 | `ArrowIcon` шеврон вправо `M7 5l5 5-5 5` | src/features/home/HomePage.tsx:25 (:98, :104) | «Все сметы» → Главная | **16×16** | **0 0 20 20** | 1.6 (**1.28**) | round / round | currentColor |
| 44 | `KindIcon`: чат — облачко; ТРОИС — щит с галочкой; документы — лист | src/features/home/ReferenceChat/HistoryList.tsx:25 (paths :20–23) | История вопросов чата → Главная | 14×14 | 0 0 16 16 | 1.4 (1.225) | round / round | `--tf-green` / `--tf-ai` #c98a12 / `--tf-info` #2c4f86 (ReferenceChat.css:29–31) |
| 45 | `PersonIcon` (человек) | src/features/home/ReferenceChat/HistoryList.tsx:32 | Бейдж «Чат <автор>» | 12×12 | 0 0 16 16 | 1.6 (1.2) | round / — | currentColor |
| 46 | Камера «с фото» | src/features/home/ReferenceChat/HistoryList.tsx:63 | Пометка вопроса с фото | 12×12 | 0 0 12 12 | **1.3** (1.3) | **— / —** | `--tf-faint` (ReferenceChat.css:26) |
| 47 | Логотип чата (строки + лупа) | src/features/home/ReferenceChat/ReferenceChat.tsx:333 | `.rc-logo` → Главная, чат подбора | 18×18 | 0 0 20 20 | 1.7 (1.53) | round / round | `--tf-green` |
| 48 | Картинка (пустой чат) | src/features/home/ReferenceChat/ReferenceChat.tsx:355 | `.rc-empty-icon` | **28×28** | **0 0 24 24** | 1.6 (1.867) | round / round | `--tf-green` |
| 49 | Скрепка | src/features/home/ReferenceChat/ReferenceChat.tsx:389 | `.rc-attach` «Добавить фото» | 18×18 | 0 0 20 20 | 1.7 (1.53) | round / round | `--tf-text-2` → hover `--tf-green` |
| 50 | Стоп (квадрат rx 2) | src/features/home/ReferenceChat/ReferenceChat.tsx:398 | `.rc-send` «Остановить» | 14×14 | **0 0 14 14** | — (**fill**) | — | #fff |
| 51 | Стрелка вверх «Отправить» `M10 16V4M5 9l5-5 5 5` | src/features/home/ReferenceChat/ReferenceChat.tsx:401 | `.rc-send` | 18×18 | 0 0 20 20 | **1.9** (1.71) | round / round | #fff на `--tf-green` |
| 52 | Закрыть × `M4 4l8 8…` | src/features/home/ReferenceChat/RoadGame.tsx:71 | `.rc-game-close` «Закрыть игру» | **12×12** | 0 0 16 16 | 1.8 (1.35) | round / — | `--tf-muted` |
| 53 | «Поделиться» (человек + плюс) | src/features/home/ReferenceChat/Thread.tsx:44 | Кнопка `.share` под ответом чата | 14×14 | 0 0 16 16 | 1.5 (1.3125) | round / round | currentColor |
| 54 | Шеврон вправо `M4.5 3l3 3-3 3` | src/features/utilFee/UtilFeePage.tsx:298 | ListTable `.uf-chevron` → Утильсбор (поворот 90°) | 12×12 | 0 0 12 12 | 1.6 (1.6) | round / round | currentColor |
| 55 | Книга «Справочник» (атрибуты на `<path>`) | src/shared/components/AppHeader/AppHeader.tsx:49 (выводится :101) | Кнопка подсказок в шапке → все страницы | 16×16 | 0 0 16 16 | 1.5 | round / round | currentColor |
| 56 | `ICONS.picker` — лупа (r **4.2**, ручка 10.2→13.5) | src/features/goods/components/ReviewSheet/sheetCells.ts:125 (шаблон :123) | Ячейка кода, «Выбрать из справочника» (`.xs-tool` 24×24) → Смета, «Проверка» | 15×15 | 0 0 16 16 | 1.6 (1.5) | round / round | `--tone` = `--tf-muted` |
| 57 | `ICONS.agent` — искра (4-луч. звезда **контуром**) | sheetCells.ts:126 | Ячейка кода, «Подобрать код ИИ» | 15×15 | 0 0 16 16 | 1.6 (1.5) | round / round | `--tone` по статусу (ReviewSheet.css:104–108) |
| 58 | `ICONS.decision` — закладка с плюсом | sheetCells.ts:127 | «В базу решений» | 15×15 | 0 0 16 16 | 1.6 (1.5) | round / round | `--tf-muted` |
| 59 | `ICONS.saved` — закладка с галочкой, заливка `fill-opacity .18` | sheetCells.ts:128 | «Уже в базе решений» | 15×15 | 0 0 16 16 | 1.6 (1.5) | round / round | `--tf-green` + fill .18 |
| 60 | CSS data-URI шеврон вниз `M3 4.5l3 3 3-3` | src/shared/styles/base.css:129 | Все `<select>` (фон, `right 10px center`) | 12×12 | 0 0 12 12 | 1.5 | round / round | **`#5b635e` хексом** |
| 61 | То же, в `select::picker-icon` (плашка 30px) | src/shared/styles/base.css:141 | `<select>` в Chrome/Edge (`appearance: base-select`), переворот `scaleY(-1)` | 12×12 | 0 0 12 12 | 1.5 | round / round | `#5b635e` |
| 62 | То же | src/features/goods/components/ImportStep/ExcelPreview.css:40 | Заголовок колонки `td.xp-pick` в jspreadsheet → «Импорт» | 12×12 | 0 0 12 12 | 1.5 | round / round | `#5b635e` |
| 63 | То же | src/features/nct/nct.css:81 | `.nct-picker` → НКТ | 12×12 | 0 0 12 12 | 1.5 | round / round | `#5b635e` |
| 64 | То же | src/features/nct/nct.css:88 | `.nct-head-menu` → НКТ | 12×12 | 0 0 12 12 | 1.5 | round / round | `#5b635e` |
| 65 | То же | src/features/nct/nct.css:101 | `.nct-menu-button` → НКТ | 12×12 | 0 0 12 12 | 1.5 | round / round | `#5b635e` |
| 66 | Логотип TradeFlow (плашка-градиент rx 116, куб, круг с стрелкой) | public/tradeflow-c.svg | Шапка (AppHeader.tsx:84, 32×32), favicon (index.html:7) | 32×32 | 0 0 512 512 | 34 и 26 (2.125 и 1.625 при 32px) | round / round | `#10B981`→`#047857`, `#fff` — **не токены, не совпадают с `--tf-green` #1e5b3c** |
| 67 | Логотип PNG | public/tradeflow-c-32.png | favicon 32×32 (index.html:8) | 32×32 | — | — | — | растр |
| 68 | Логотип PNG | public/tradeflow-c-192.png | apple-touch-icon (index.html:9) | 192×192 | — | — | — | растр |

#### Г. Юникод-глифы и эмодзи в роли иконок

| Глиф | Смысл | Где (файл:строка) | Кол-во | Размер / цвет |
|---|---|---|---|---|
| `×` | Закрыть баннер ошибки/уведомления (`.banner button`, app-shell.css:36: `--fs-lg` 16px, `color: inherit`) | AgentLogPage.tsx:59, BaseTab.tsx:80, :81, MatchTab.tsx:176, NomenclaturePage.tsx:79, ProductDirectoryPage.tsx:78, DocumentsBasePage.tsx:74, LegalActsUpdates.tsx:44, EmployeesPage.tsx:115, :116, ExportCheckPage.tsx:154, GoodsEstimatesPage.tsx:122, UserActionsPage.tsx:58, UtilFeePage.tsx:107 | 14 | 16px |
| `×` | Закрыть панель/окно/редактор | DirectoryTransfer.tsx:69, CodeCheck.tsx:70, RiskIndicatorsPanel.tsx:56 (`.dir-transfer-close` 16px), CodeNotice.tsx:20 (16px), GoodsCalculator.tsx:395, EstimatesSidebar.tsx:45, RowPhotos.tsx:97, TranslatorDocumentPage.tsx:329, PhotoLightbox.tsx:37 (круг 30px, 16px) | 9 | 16px в основном |
| `×` | Удалить / убрать элемент | ExportCheckPage.tsx:148 (`.ec-decl .icon-button` **20px**, ExportCheckPage.css:36), EstimatesSidebar.tsx:77, HistoryList.tsx:67, ReferenceChat.tsx:378, ShareDialog.tsx:77, TranslatorDocumentPage.tsx:288 (очистить поиск), UtilFeePage.tsx:198 | 7 | 14–20px |
| `×` (знак умножения в формулах, не иконка) | ItpCalculator.tsx:47, :49 (`.rs-op` 16px), ParamChips.tsx:165, :178 (`.rv-param-op` 12px) | 4 | — |
| `✓` | Готово / применено / совпадает | ExportCheckPage.tsx:17, :184 (круг 28px), :245; AgentPanel.tsx:347; BaseCard.tsx:54; ResultCard.tsx:67, :110, :135 (`.ag-done` 13px `--tf-green`); CalculatorStepper.tsx:37 (круг 20px, 11px); ReviewStep.tsx:363; RowPhotos.tsx:152; netWeight.ts:49, :56; TranslatorDocumentPage.tsx:323, :341; LocalActs.tsx:102; sheetCells.ts:141; CSS TnvedPicker.css:37 (`' ✓'`, `--tf-green`) | 18 | 11–16px |
| `✕` | Ошибка / расхождение | ExportCheckPage.tsx:17, :184; netWeight.ts:50, :57 | 4 | — |
| `!` / `?` / `•` | Тон проблемы | CalculationErrors.tsx:16; ExportCheckPage.tsx:184 | 2 | — |
| `⚠` | Предупреждение | DecisionsPage.tsx:132, CalculatorStepper.tsx:37, TranslatorDocumentPage.tsx:319, :336, UtilFeePage.tsx:141, matchGroups.ts:142; CSS ceramics.css:114 (`'⚠ '`) | 7 | `--tf-warn-text` |
| `↗` | Внешняя ссылка | Как отдельная кнопка: NomenclaturePage.tsx:118, AgentSteps.tsx:90, Thread.tsx:181; в тексте ссылки: AgentLogEntry.tsx:62, :63, DataUpdatesPage.tsx:67, DecisionDrawer.tsx:146, DocumentsBasePage.tsx:192, LegalActsUpdates.tsx:165, LocalActs.tsx:77 (×2), BaseCard.tsx:58, DeclarationsLink.tsx:19, :27, DocumentsAnswer.tsx:132, :134, ResultCard.tsx:112, :144, Answer.tsx:128; CSS: CodeCheck.css:34, nomenclature.css:75, AgentEvidence.css:7 | 23 | — |
| `→` | «Дальше» на основной кнопке (`aria-hidden`) | MatchTab.tsx:199, ResultDetails.tsx:158, ImportStep.tsx:76, ReviewStep.tsx:342; в тексте: AgentLogPage.tsx:106, UserActionsPage.tsx:106 («Старее →»), UtilFeePage.tsx:318 | 7 | — |
| `←` | Назад / «Новее» | TranslatorDocumentPage.tsx:259 (`.tr-back`), AgentLogPage.tsx:105, UserActionsPage.tsx:104 | 3 | — |
| `↑` `↓` | Предыдущий / следующий абзац | TranslatorDocumentPage.tsx:327, :328 (`.tr-seg-nav .icon-button` 16px) | 2 | 16px |
| `‹` `›` | Листать фото | RowPhotos.tsx:85, :86 (круг 42px, 24px); PhotoLightbox.tsx:38, :46 (круг 38px, 24px) | 4 | 24px |
| `›` | Раскрыть строку | ceramics ResultsTable.tsx:90 | 1 | — |
| `▾` `▴` | Раскрыть/свернуть шаги | AgentSteps.tsx:77, Thread.tsx:178; CSS documents.css:23 (`▾` с `rotate(-90deg)` = «вправо», 11px, `--tf-faint`) | 3 | 11px |
| `✦` | ИИ | RowPanel.tsx:40 (`.rp-sparkle`, `--tf-ai`, ResultStep.css:229), выводится :88, :96 | 1 (2 вывода) | наследует 13–14px |
| `★` `⇄` `🗑` | Сделать главным / перенести / удалить фото | RowPhotos.tsx:111, :116, :147 (`.rp-action b` 14px `--tf-green`, RowPhotos.css:42) | 3 | 14px |
| `≠` `…` `?` `!` | Метка статуса ИИ на кнопке ячейки | sheetCells.ts:133–144 (`.xs-tool i` 12px плашка) | 5 значений | 11px |
| Эмодзи инструментов агента (🔍 ✔️ 📂 📄 🗂️ 📚 📋 🔗 🔎 🌐 🖼️ 📷 📑 🗃️ 📖, в чате ещё ®️) | Шаг агента | AgentSteps.tsx:5–8 (16 ключей), Thread.tsx:13 (17 ключей) — **два дублирующихся словаря** | 33 | `.ag-step-icon` 12px |
| Эмодзи статусов (✅ 🤖 ⚠ ❌ ✔) | Статус марки | ceramics matchGroups.ts:140–150 | 6 | — |

### 3.3. Дубли по смыслу

**1. «Закрыть / ×» — 7 вариантов SVG + 2 глифа (`×`, `✕`).**

| Вариант | Файл:строка | Размер | viewBox | Path | stroke-width (эфф.) | linejoin |
|---|---|---|---|---|---|---|
| `CloseIcon` | icons.tsx:9 | 16 (12 в nct-units) | 16 | `m4 4 8 8M12 4l-8 8` (размах 8) | 1.5 (1.5 / 1.125) | round |
| AgentPanel | AgentPanel.tsx:352 | 14 | 16 | `M4 4l8 8…` (размах 8) | 1.6 (1.4) | — |
| RoadGame | RoadGame.tsx:71 | 12 | 16 | `M4 4l8 8…` (размах 8) | 1.8 (1.35) | — |
| ItpCalculator | ItpCalculator.tsx:43 | 16 | 16 | `M4.5 4.5l7 7…` (размах 7) | 1.6 (1.6) | — |
| ReviewStep | ReviewStep.tsx:389 | 14 | 16 | `M4.5 4.5l7 7…` (размах 7) | 1.6 (1.4) | — |
| RowPanel `arrow()` | RowPanel.tsx:81 | 16 | 16 | `M4.5 4.5l7 7…` (размах 7) | 1.7 (1.7) | round |
| Круг с × (статус) | AgentSteps.tsx:64 | 16 | 16 | `M5.8 5.8l4.4 4.4…` в круге r 6.5 | 1.6 | — |
| Глиф `×` | 30 кнопок (см. 3.2.Г) | шрифт 16px (20px в ExportCheckPage.css:36) | — | — | — | — |
| Глиф `✕` | ExportCheckPage.tsx:17, :184; netWeight.ts:50, :57 | — | — | — | — | — |

Итог: размеры 12 / 14 / 16, размах креста 7 и 8, толщина 1.5 / 1.6 / 1.7 / 1.8 (на экране 1.125–1.7); Modal/Drawer — SVG, а баннеры, лайтбокс, редактор переводчика, список смет — текстовый `×`.

**2. Шеврон вниз — 6 вариантов.**

| Вариант | Где | Размер | viewBox | Path | sw (эфф.) |
|---|---|---|---|---|---|
| A | TypeCombo.tsx:86, ColumnFieldMenu.tsx:73, ImportStep.tsx:131, ParamChips.tsx:134 | 12 | 12 | `M3 4.5l3 3 3-3` | 1.5 (1.5) |
| A-CSS | base.css:129, :141, ExcelPreview.css:40, nct.css:81, :88, :101 | 12 | 12 | тот же, цвет `#5b635e` хексом | 1.5 |
| B | BudgetTool.tsx:107, AppHeader.tsx:50, RatesConverter.tsx:51 | 10 | 10 | `M2.5 4l2.5 2.5L7.5 4` | 1.5 (1.5) |
| B-9 | AntiDumpingChooser.tsx:98 | **9** | 10 | тот же | 1.5 (1.35) |
| C | AgentPanel.tsx:337 | 14 | 16 | `M4 6l4 4 4-4` | 1.6 (1.4) |
| D | RowPanel.tsx:80 | 16 | 16 | `M4 6l4 4 4-4` | 1.7 (1.7) |
| Глиф | `▾` AgentSteps.tsx:77, Thread.tsx:178, documents.css:23 | 11px шрифт | — | — | — |

В `icons.tsx` шеврона вниз нет вообще, хотя есть Left/Right.

**3. Шеврон вверх — 2 SVG:** AgentPanel.tsx:334 (14px, sw 1.6 → 1.4) и RowPanel.tsx:79 (16px, sw 1.7); оба `M4 10l4-4 4 4`, одна функция «предыдущая строка» в двух соседних панелях одной страницы. Плюс глиф `▴` (AgentSteps.tsx:77, Thread.tsx:178).

**4. Шеврон вправо / влево — 4 SVG + глифы.** `ChevronRightIcon` icons.tsx:12 (16 → 14 CSS, `m6 3.5 4.5 4.5…`, sw 1.5 → 1.3125); UtilFeePage.tsx:298 (12, viewBox 12, `M4.5 3l3 3-3 3`, sw 1.6); HomePage `ArrowIcon` :25 (16 при viewBox 20, `M7 5l5 5-5 5`, sw 1.6 → 1.28); `ChevronLeftIcon` icons.tsx:11 (14 через CSS). Глифы: `›` ResultsTable.tsx:90; `‹ ›` RowPhotos.tsx:85–86, PhotoLightbox.tsx:38/46 (24px); `▾ rotate(-90deg)` documents.css:23; `←` TranslatorDocumentPage.tsx:259 вместо `ChevronLeftIcon` у такой же кнопки «назад».

**5. «Копировать» — 2 SVG.** icons.tsx:6 (16px, sw 1.5, linecap round) и CopyIcon.tsx:5 (12/13/14px, sw 1.4, **без linecap**). Path одинаковый. Комментарий в CopyIcon.tsx:1 называет её «единым значком копирования на всём сайте», но RowActions.tsx:8 берёт другую.

**6. «Галочка» — 7 SVG + глиф.** icons.tsx:10 (`m3.5 8.5 3 3 6-7`, sw 1.5); CopyIcon.tsx:4 (тот же path, sw 1.8); AgentSteps.tsx:66 (`M5.3 8.2l1.9 1.9 3.6-3.8` в круге, sw 1.6); ResultTable.tsx:24 ok (`M2.8 6.3 5 8.4l4.2-4.6`, viewBox 12, sw 1.8); sheetCells.ts:128 (`m6 6.6 1.5 1.5 2.6-2.8` в закладке); HistoryList.tsx:21 (щит ТРОИС, `m5.9 8 1.5 1.5 2.8-3`); HomePage.tsx:24 (`M4 10.5l4 4 8-9`, viewBox 20). Глиф `✓` — 18 мест. Два разных компонента называются `CheckIcon` (icons.tsx:10 и HomePage.tsx:24), третий — `CheckIcon({state})` в AgentSteps.tsx:63.

**7. «Поиск / лупа» — 3 варианта.** `SearchIcon` icons.tsx:4 (круг cx 7 r **4.5**, ручка `10.5→13.5`, sw 1.5, 16px); sheetCells.ts:125 (r **4.2**, ручка `10.2→13.5`, sw 1.6, 15px); ReferenceChat.tsx:333 (лупа r 2.6 + строки, viewBox 20, sw 1.7, 18px).

**8. «ИИ / искра» — 4 варианта.** AgentPanel.tsx:378/:386 (fill, `M8 1.5l1.4 3.6 3.6 1.4…`, малая звезда `12.5 10.5 … .6/1.4`); BudgetTool.tsx:70 (fill, `1.3 3.6 3.7 1.4`, малая `12.8 10.5 … .6 1.6 / 1.7`, т. е. на 0.1–0.3 по-другому); sheetCells.ts:126 (**контур**, одна 4-лучевая звезда `M8 1.8 9.4 6.6 14.2 8…`, sw 1.6); RowPanel.tsx:40 глиф `✦` (`--tf-ai`). Цвет: в RowPanel — `--tf-ai` #c98a12, в остальных — currentColor кнопки.

**9. «Загрузка / выгрузка файла» — 6 вариантов.** `UploadIcon` icons.tsx:13 (вверх в лоток, sw 1.5, 22/18 через CSS); `DownloadIcon` icons.tsx:16 (вниз в лоток, sw 1.5, 15 через CSS); ResultStep.tsx:380 (вниз на черту `M3 13.5h10`, sw 1.6, 16) — та же «выгрузка», но рисунок другой; ReviewStep.tsx:370 (стрелка вниз без черты, 14, sw 1.6) — «следующая проблема», внешне почти как скачивание; отправка ↑: AgentPanel.tsx:408 (16, viewBox 16, sw 1.6) и ReferenceChat.tsx:401 (18, viewBox 20, sw 1.9) — одинаковая функция «Отправить» в двух чатах.

**10. «Плюс» — 3 варианта.** HomePage `PlusIcon` :21 (20, viewBox 20, размах 11, sw 1.6); EstimatesSidebar.tsx:49 (14, viewBox 14, размах 9, sw 1.8); ItemCard.tsx:18 (18, viewBox 16, размах 7, sw 1.4 → 1.575). Плюс «человек с плюсом» Thread.tsx:44.

**11. «Ещё ⋯» — 1 рисунок, 3 копии, 2 размера:** AgentPanel.tsx:341 (**14px**), ResultMenu.tsx:39 и ReviewStep.tsx:312 (16px). Path одинаковый (r 1.3 в точках 3.5/8/12.5).

**12. «Инфо i» — 5 одинаковых копий** (DecisionsPage.tsx:150, NomenclaturePage.tsx:130, ProductDirectoryPage.tsx:112, GoodsCalculator.tsx:480, UtilFeePage.tsx:230), не вынесены в `icons.tsx`. Отличий нет.

**13. «Предупреждение» — SVG `AlertIcon` (icons.tsx:14, только НКТ) и глиф `⚠` (7 мест), плюс `!`/`?` в `StateIcon` (ResultTable.tsx:24).**

**14. «Внешняя ссылка» — SVG `ExternalIcon` (icons.tsx:15, только NctBatchPage.tsx:346) и глиф `↗` (23 места, из них 3 в CSS `::after`/`::before`).**

**15. «Человек» — 2 SVG:** PersonIcon HistoryList.tsx:32 (12px, голова r 2.6 в cx 8, sw 1.6 → 1.2) и Thread.tsx:44 (14px, голова r 2.5 в cx 6 + плюс, sw 1.5 → 1.3125).

**16. «Удалить» — `TrashIcon` (icons.tsx:17, только НКТ), эмодзи `🗑` (RowPhotos.tsx:147), глиф `×` (EstimatesSidebar.tsx:77, HistoryList.tsx:67 и др.).**

**17. Словарь эмодзи инструментов агента продублирован:** AgentSteps.tsx:5–8 (16 ключей) и Thread.tsx:13 (17 ключей, лишний `check_trademarks: '®️'`).

### 3.4. Иконки на подложках

| Подложка | Файл:строка (CSS) | Где | Размер плашки | Радиус | Фон | Цвет иконки | Иконка внутри |
|---|---|---|---|---|---|---|---|
| `.home-action-icon` | src/features/home/HomePage.css:54 | Плитки быстрых действий, Главная | 30×30 | `--tf-radius` 8px | `--tf-green-soft` #edf2ee | `--tf-green` #1e5b3c | SVG 20px (`PlusIcon`/`CodesIcon`/`UtilFeeIcon`/`CheckIcon`) |
| `.home-action.primary .home-action-icon` | HomePage.css:62 | «Новая смета» | 30×30 | 8px | `rgba(255,255,255,.14)` | #fff | SVG 20px |
| `.rc-logo` | src/features/home/ReferenceChat/ReferenceChat.css:7 | Заголовок чата | 32×32 | 8px | `--tf-green-soft` | `--tf-green` | SVG 18px |
| `.rc-empty-icon` | ReferenceChat.css:71 | Пустой чат | 60×60 | `--tf-radius-card` 12px | `--tf-green-soft` | `--tf-green` | SVG 28px |
| `.rc-send` | ReferenceChat.css:181 | Отправить / Остановить | 34×34 | 8px | `--tf-green` | #fff | SVG 18px (↑) / 14px (стоп) |
| `.ag-send` | src/features/goods/agent/agent.css:207 | Отправить в чате агента | **32×32** | 8px (button, base.css:195) | `--tf-green` (основная кнопка) | #fff | SVG 16px |
| `.drop-zone-icon` | src/shared/components/DropZone/DropZone.css:15 | Зона загрузки файла | 48×48 (compact 40×40, :25) | **50% (круг)** | `--tf-green-soft`, hover `--tf-card` | `--tf-green` | `UploadIcon` 22px (compact 18px) |
| `.drop-zone-steps li::before` | DropZone.css:20 | Номера шагов под зоной | 22×22 | 50% | `--tf-card` + рамка 1px `--tf-green-border` #b8d3c1 | `--tf-green` | цифра 11px |
| `.rs-state` | src/features/goods/components/ResultStep/ResultStep.css:97–100, :175 | Значок состояния строки, «Результат» | 16×16 | 50% | bad `--tf-error` #a32626 / warn `--tf-warn-dot` #e0a21b / off `--tf-chip` #f1f3f0 / todo `--tf-warn-bg` #fff3d6 | #fff / `--tf-text` / `--tf-muted` / `--tf-ai` | `StateIcon` 12px |
| `.ec-verdict-icon` | src/features/exportCheck/ExportCheckPage.css:54–57 | Итог сверки экспортной | 28×28 | 50% | `--tf-ok` #1c6b43 / `--tf-warn-text` #7a4e00 / `--tf-error` | #fff | глиф `✓` `!` `✕` 16px (`--fs-lg`) |
| `.est-step-num` | src/features/goods/calculator/GoodsCalculator.css:23–25, :35–38 | Шаги сметы | 20×20 | 50% | active `--tf-green`; done `--tf-green-soft`; рамка 1.5px | #fff / `--tf-ok` / `--tf-green`; unfinished `--tf-ai` без рамки | цифра / глиф `✓` 11px / `⚠` 13px |
| `.image-lightbox-close` | src/shared/components/PhotoLightbox/PhotoLightbox.css:79 | Закрыть фото | 30×30 | 50% | `--tf-card` + рамка `--tf-border`, тень `--tf-shadow-1` | `--tf-text` → hover `--tf-error` | глиф `×` 16px |
| `.image-gallery-arrow` | PhotoLightbox.css:4 (узкий экран :41) | Листать фото | 38×38 (32×32) | 50% | `--tf-card` + рамка, тень `--tf-shadow-pop` | `--tf-green` | глиф `‹ ›` 24px |
| `.rp-nav` | src/features/goods/components/RowPhotos/RowPhotos.css:14 | Листать фото строки | 42×42 | 50% | `rgba(255,255,255,.14)`, hover `.3` | #fff | глиф `‹ ›` 24px (`--fs-2xl`) |
| `.xs-tool` | src/features/goods/components/ReviewSheet/ReviewSheet.css:100 | Кнопки в ячейке кода | 24×24 | `--tf-radius-sm` 4px | прозрачный, hover `--tf-chip` + рамка | `--tone` | SVG 15px; бейдж `i` 12px со своим фоном `--tone` (:103) |
| `.icon-button` / `.icon-button.sm` | src/shared/styles/base.css:203, :209 | Кнопки-иконки по всему сайту | 32×32 / 28×28 | 8px | `--tf-card` + рамка; `.ghost` — прозрачный | `--tf-text-2` | SVG 12–17px или глиф |
| `.dir-act` | src/shared/styles/list-page.css:107 | Действия строки справочника | 28×28 | 8px | прозрачный, hover `--tf-chip` / `--tf-error-bg` | `--tf-faint` | SVG 16px |
| `.rc-attach` | ReferenceChat.css:176 | Скрепка | 34×34 | 8px | прозрачный, hover `--tf-chip` | `--tf-text-2` | SVG 18px |
| `.rc-game-close` | ReferenceChat.css:214 | Закрыть игру | 24×24 | 8px | прозрачный, hover `--tf-chip` | `--tf-muted` | SVG 12px |
| `select::picker-icon` | src/shared/styles/base.css:141 | Стрелка `<select>` | 30px × высота поля | `0 8px 8px 0` | `inherit` (цвет поля) | `#5b635e` | data-URI 12px |
| Логотип | public/tradeflow-c.svg | Шапка, favicon | 512 (32 на экране) | rx 116 (22.66%) | градиент `#10B981`→`#047857` | #fff; внутренний круг r 82 #fff со стрелкой `#047857` | куб stroke 34 |

Итог по плашкам: квадратные плашки 30 / 32 / 34 / 60 px с радиусом 8 или 12; круглые 16 / 20 / 22 / 28 / 30 / 38 / 40 / 42 / 48 px. Соотношение иконки к плашке: 20/30 = 0.667, 18/32 = 0.5625, 28/60 = 0.467, 22/48 = 0.458, 18/34 = 0.529, 16/32 = 0.5, 12/16 = 0.75.

### 3.5. Смешение стилей

- **Заливка против контура.** Заливкой нарисованы: три точки «ещё» (AgentPanel.tsx:341, ResultMenu.tsx:39, ReviewStep.tsx:312), искра ИИ (AgentPanel.tsx:378, :386, BudgetTool.tsx:70), стоп (ReferenceChat.tsx:398), точки в «инфо» (5 копий, `r .4`) и в `StateIcon` (ResultTable.tsx:24), полупрозрачная заливка закладки (sheetCells.ts:128, `fill-opacity .18`). Остальное — контур. Искра ИИ в таблице проверки (sheetCells.ts:126) — контурная, на соседней панели агента — залитая.
- **Где задаются атрибуты.** В AppHeader.tsx:49–50, RatesConverter.tsx:51, BudgetTool.tsx:107, AntiDumpingChooser.tsx:98 fill/stroke стоят на `<path>`, во всех остальных — на `<svg>`.
- **linecap / linejoin.** round/round: 30 из 53 инлайн-SVG (25 с атрибутами + 5 через объект `icon` в HomePage.tsx:20), все 14 в icons.tsx, 4 в sheetCells.ts, 6 data-URI, CopyIcon.tsx:4. Только `linecap round`, linejoin по умолчанию (miter): AgentPanel.tsx:352, AgentSteps.tsx:64, ItemCard.tsx:18, ItpCalculator.tsx:43, ReviewStep.tsx:389, EstimatesSidebar.tsx:49, :87, RoadGame.tsx:71, HistoryList.tsx:32, 5 копий «инфо». Только `linejoin round`, linecap butt: CopyIcon.tsx:5. Ничего не задано (butt/miter): HistoryList.tsx:63 (камера), AgentSteps.tsx:65 (пунктирный круг).
- **Толщина.** Значения в коде: 1.3 (1), 1.4 (8 инлайн + CopyIcon.tsx:5), 1.5 (icons.tsx + 11 инлайн + 6 data-URI), 1.6 (18 инлайн, из них 5 в HomePage + 4 в sheetCells.ts), 1.7 (EstimatesSidebar.tsx:87, RowPanel.tsx:39, ReferenceChat.tsx:333, :389), 1.8 (CopyIcon.tsx:4, EstimatesSidebar.tsx:49, ResultTable.tsx:24, RoadGame.tsx:71), 1.9 (ReferenceChat.tsx:401), 2 (CSS nct.css:143). Из-за разных viewBox и CSS-размеров на экране линии от **1.05px** (CopyColumn, 12px) до **2.0625px** (UploadIcon в DropZone, 22px) и **2.0px** (GoodsEstimatesPage.tsx:141).
- **viewBox.** Шесть сеток: 10 (4 шт.), 12 (8 + 6 CSS), 14 (2), 16 (основная), 18 (1), 20 (HomePage ×5, ReferenceChat ×3), 24 (2), 512 (логотип).
- **Цвет.** Везде `currentColor` или токен, кроме: 6 data-URI с `#5b635e` (значение `--tf-muted`, в тёмной теме или при смене токена не поменяется); логотип `#10B981`/`#047857` — не из палитры (`--tf-green` #1e5b3c); `#fff` на `.ec-verdict-icon`, `.rs-state.bad`, `.rp-nav`, `.home-action.primary` задан литералом.
- **Один смысл — SVG и текстовый глиф одновременно:** закрыть (SVG в Modal/Drawer, `×` в 30 кнопках), галочка (7 SVG, `✓` в 18 местах), предупреждение (`AlertIcon` и `⚠`), внешняя ссылка (`ExternalIcon` и `↗`), удалить (`TrashIcon`, `🗑`, `×`), ИИ (SVG и `✦`), назад (`ChevronLeftIcon` и `←`). Эмодзи (🔍 📂 🗑 ✅ ❌ 🤖) рисуются системным цветным шрифтом и не берут `currentColor`.

---
## 4. Статусы и метки

### Обозначения к разделам 4–5

Пути указаны относительно `frontend/src/`. Значения токенов взяты из `shared/styles/base.css:42-69`:
`--tf-ok #1c6b43 / --tf-ok-bg #eef7f1`, `--tf-green #1e5b3c / --tf-green-soft #edf2ee / --tf-green-border #b8d3c1`,
`--tf-warn-text #7a4e00 / --tf-warn-bg #fff3d6 / --tf-warn-border #f0d58a / --tf-warn-dot #e0a21b`, `--tf-ai #c98a12`,
`--tf-error #a32626 / --tf-error-bg #fef2f2 / --tf-error-border #f1c9c9`, `--tf-info #2c4f86 / --tf-info-bg #eef2fa`,
`--tf-chip #f1f3f0`, `--tf-text-2 #4f5752`, `--tf-muted #5b635e`, `--tf-faint #626a65`, `--tf-border #e3e6e2`, `--tf-border-strong #8a918c`.

Эталонные компоненты (base.css):
- `.badge` (`base.css:216-220`): inline-flex, min-height 22px, padding 2px 8px, radius 999px, 11px/600, line-height 1.2. Нейтральный — фон `--tf-chip` #f1f3f0, текст `--tf-text-2` #4f5752; `.ok` — #eef7f1/#1c6b43; `.warn` — #fff3d6/#7a4e00; `.error` — #fef2f2/#a32626; `.info` — #eef2fa/#2c4f86.
- `.status-dot` (`base.css:221-228`): точка 7×7px, gap 8px, текст 13px/500 #4f5752. Нейтральная точка `--tf-faint` #626a65; `.ok` — точка #1c6b43, текст остаётся #4f5752; `.warn` — точка `--tf-warn-dot` #e0a21b, текст #7a4e00, вес 600; `.error` — точка и текст #a32626, вес 600; `.info` — точка #2c4f86, текст #4f5752.



### 4.1 Статусы по сущностям

| Сущность | Код → текст | Тон / цвет | Форма | Класс, файл:строка | Где показан |
|---|---|---|---|---|---|
| **Смета** | `Черновик` (backend `service/goods/estimates.go:91`) | нейтральный: #f1f3f0 / #4f5752 | бейдж | `.badge.es-status` `goods/components/EstimatesSidebar/EstimatesSidebar.tsx:69`; на активном пункте фон #fff (`EstimatesSidebar.css:60`) | список смет слева |
| | `Рассчитано` | ok: #eef7f1 / #1c6b43 | бейдж | там же | |
| | `Черновик` | **warn**: точка #e0a21b, текст #7a4e00 600 | точка | `.status-dot.warn.home-status` `home/HomePage.tsx:116` | главная, «Последние сметы» |
| | `Рассчитано` | ok-точка #1c6b43 | точка | `.status-dot.ok` там же | |
| | `Черновик` / `Рассчитано` | нейтральный / ok | бейдж на `<i>` | `employees/EmployeeEstimatesPanel.tsx:30` | панель смет сотрудника |
| | «Смета сотрудника: …» | warn | бейдж | `.badge.warn.estimate-owner` `goods/GoodsEstimatesPage.tsx:135` | шапка сметы у администратора |
| **Решение (база решений)** `shared/tnved/decisions.ts:53-55` | `pending` → «Не проверено» | warn #e0a21b / #7a4e00 | точка | `.status-dot.dc-status` `decisions/DecisionsPage.tsx:135`, `decisions/DecisionDrawer.tsx:90` | список и карточка |
| | `verified` → «Проверено» | ok #1c6b43 | точка | там же | |
| | `rejected` → «Отклонено» | нейтральный #626a65 (тон `''`) | точка | там же | |
| | те же 3 | warn / ok / нейтр. | **бейдж** | `.badge` `agentLog/AgentLogEntry.tsx:57` | журнал подборов, карточка запуска |
| | те же 3 | warn / ok / нейтр. | точка | `.status-dot` `agentLog/AgentLogPage.tsx:168` | журнал подборов, таблица |
| | источник: `agent`/`manual`/`import` → «подбор ИИ»/«вручную»/«импорт» | — | текст | `decisions/decisionsApi.ts:28` | |
| | «ИИ ошибся» | — | только фильтр | `decisions/DecisionsPage.tsx:26` | |
| **Товар справочника (проверка)** | `operator_verified` → «Проверено» | ok | точка | `.status-dot.directory-status` `directories/products/ProductDirectoryPage.tsx:101-102` | справочник товаров |
| | `needs_review` → «Проверить» (title «Требует проверки») | warn | точка | там же | |
| | архив → «В архиве» | нейтральный | точка | там же | |
| | переключатель «Требует проверки / Проверено» | у активного точка 7px: review `--tf-ai` #c98a12, verified `--tf-green` #1e5b3c | сегмент с точкой `::before` | `.drawer-status` `shared/styles/drawer.css:67-70`, `directories/components/StatusToggle.tsx:6-8` | боковая панель товара |
| | «Нет в номенклатуре» | **свой класс**: #fff3d6 / #7a4e00, min-height **24px**, padding **4px 8px**, line-height **1.1** | плашка | `.directory-status.needs_review` `shared/styles/verification-status.css:3-16`; `goods/components/DirectoryPickerModal/DirectoryPickerModal.tsx:140` | окно выбора кода. Класс назван «needs_review», а текст про номенклатуру. Вариант `operator_verified` — #edf2ee/#1e5b3c (green-soft, а не ok-bg) |
| **Строка сметы, этап 2 (проверка)** `goods/lib/reviewStatus.ts:7,34-55` | `bad` → «Ошибка расчёта» / «Ошибка прошлого расчёта» | точка в ячейке номера #a32626 | точка **6px** | `.xs-dot.error` `goods/components/ReviewSheet/ReviewSheet.css:45-46`, `sheetCells.ts:29` | лист проверки (jspreadsheet) |
| | `warn` / `todo` → «Предупреждение расчёта», «Проверьте строку», «Нужен код ТН ВЭД» | точка **`--tf-ai` #c98a12** (у `.status-dot.warn` — #e0a21b) | точка 6px | `.xs-dot.warn` `ReviewSheet.css:47` | |
| | `changed` → «Изменено — требуется пересчёт» | точка `--tf-info` #2c4f86 | точка 6px | `.xs-dot.changed` `ReviewSheet.css:48` | |
| | `ok` → «Рассчитано» / «Без ошибок в прошлом расчёте» / «Код готов, расчёта ещё не было» | без точки | только title | `sheetCells.ts:31` | |
| | `off` → «Исключена из расчёта» | — | title | | |
| | ячейка с ошибкой / предупреждением | #fef2f2/#a32626; #fff3d6/#7a4e00 | заливка ячейки | `.xs-err`, `.xs-warn` `ReviewSheet.css:66-67` | |
| | строка подбора ИИ | #edf2ee + полоса inset 3px #1e5b3c | полоса | `.xs-agent-row` `ReviewSheet.css:80-81` | |
| | «ИИ» у кода | #f1f3f0/#4f5752, radius **4px**, padding 1px 5px, 11px/600 | метка | `.xs-ai` `ReviewSheet.css:93`, `sheetCells.ts:86` | |
| | фильтры-пилюли проблем (`noCode` «Нет кода» и др.) | error: border #f1c9c9, bg #fef2f2, текст #a32626; warn: #f0d58a / #fff3d6 / #7a4e00; neutral: #e3e6e2 / #f1f3f0 / #4f5752; active — inset 1.5px currentColor | чип 28px с точкой 6px | `.rv-pchip` `goods/components/ReviewStep/ReviewStep.css:104-110`, `ReviewStep.tsx:364-367` | панель над листом |
| | «✓ Все коды указаны…» | — | текст | `.rv-all-ok` `ReviewStep.tsx:363` | |
| **Строка сметы, этап 3 (результат)** `goods/components/ResultStep/ResultTable.tsx:19-20` | `bad` → «Ошибка» | круг 16px #a32626, иконка #fff | иконка в круге | `.rs-state.bad` `ResultStep.css:97-98` | таблица результата |
| | `warn` → «Проверить» | круг **#e0a21b**, иконка #17201b | иконка | `.rs-state.warn` `ResultStep.css:99` | |
| | `todo` → «Не указана цена» | круг #fff3d6, иконка **#c98a12** | иконка | `.rs-state.todo` `ResultStep.css:175` | |
| | `off` → «Исключена» | #f1f3f0 / #5b635e | иконка | `.rs-state.off` `ResultStep.css:100` | |
| | баннер проблем: `error` «!», `todo` «•», `warn` «?» | значок 18px: error #a32626 / #fff; todo и warn — **#c98a12** / #fff | иконка + строка | `.rs-problem-icon` `goods/components/ResultStep/CalculationErrors.css:8-10`, `CalculationErrors.tsx:16` | |
| | счётчики «ошибки / предупреждения» | #a32626 / #7a4e00, 600 | текст | `.rs-counts` `ResultStep.css:66-69` | |
| | «оценка ИИ» у цены | warn | бейдж | `goods/components/ResultStep/RowPanel.tsx:107` | |
| | точка ИИ-цены | 6px `--tf-ai` #c98a12 | точка | `.ai-dot` `goods/components/BudgetTool/BudgetTool.css:42` | вкладка «ИИ», бюджет |
| | цена не указана (поле) | рамка #c98a12, фон #fff3d6 | рамка поля | `.rp-price.todo input` `ResultStep.css:182` | |
| | сохранение: «failed» / «unsaved» | #a32626 600 / плашка #fff3d6 #7a4e00 radius 8px, padding 2px 8px (этап 3), **4px 8px** (этап 2) | текст / плашка | `.rs-save-state` `ResultStep.css:35-36,196`; `.rv-save-state` `ReviewStep.css:37-39` | |
| **Счётчик этапа (степпер)** | строки без кода / требуют внимания | warn #fff3d6/#7a4e00; `.bad` #fef2f2/#a32626; 12px/600, lh 18px, min-width 20px, padding 0 6px | пилюля | `.est-step-count` `goods/calculator/GoodsCalculator.css:39-40`, `CalculatorStepper.tsx:38-39` | шапка сметы |
| **Документ перевода** `translator/translatorApi.ts:22-29` | `parsed` → «Не переведён» | нейтральный | бейдж | `.badge.tr-status` `translator/TranslatorPage.tsx:61`, `TranslatorDocumentPage.tsx:260` | |
| | `translating` → «Переводится» | **warn** | бейдж | | |
| | `translated` → «Переведён» | ok | бейдж | | |
| | `failed` → «Ошибка» | error | бейдж | | |
| **Сегмент перевода** `translatorApi.ts:66-71` | `machine` → «Машинный» | `--st` = `--tf-border` #e3e6e2 | полоса inset 3px слева + точка **9px** в счётчике | `.tr-seg`, `.tr-count` `translator/translator.css:51-61` | редактор документа |
| | `edited` → «Исправлен» | #e0a21b | полоса + точка 9px | `translator.css:52` | |
| | `confirmed` → «Подтверждён» | #1c6b43 | полоса + точка 9px | `translator.css:53` | |
| | `source_changed` → «Оригинал изменён» | #a32626 | полоса + точка 9px | `translator.css:54` | |
| | замечания QA | фон #fff3d6 | плашка radius 8px | `.tr-qa-chip` `translator.css:79`, `.has-qa` `translator.css:115` | |
| **НКТ, заявка** `nct/nct.ts:3-14` | `draft` «Не отправлена»; `cancelled` «Отозвано» | нейтральный | точка | `.status-dot` `nct/NctBatchPage.tsx:330`; 13px (`nct.css:148`) | Комментарий в `nct.ts:9` говорит «.badge», а выводится `.status-dot` |
| | `creating` «Создаётся»; `underRevision` «На доработке» | warn | точка | | |
| | `new` «Новая», `onModeration` «На модерации», `accepted` «Принято в работу», `readyToPublish` «Готов к публикации» | info (точка #2c4f86, текст #4f5752) | точка | | |
| | `rejected` «Отклонено» | error | точка | | |
| | `existingProductSelected` «Выбран существующий», `completed` «Выполнено» | ok | точка | | |
| | «N строк» требуют внимания | warn | точка | `nct/NctPage.tsx:65` | список партий |
| | ОКТРУ подтверждён | #1c6b43 500 + иконка 12px | текст с иконкой | `.nct-confirmed` `nct.css:142-143` | |
| | ОКТРУ ждёт | #5b635e 12px, пульсация | текст | `.nct-pending` `nct.css:145` | |
| | замечание модератора в поле | рамка #a32626, фон #fef2f2 | рамка ячейки | `.nct-cell.remark` `nct.css:107` | |
| | API/ИИ/справочники настроены | ok / warn / нейтр. | точка | `nct/SettingsDrawer.tsx:54-63` | |
| **Обновления данных** | нет данных / загружено / устарело (>30 дн.) | **8px** точка: #8a918c (`--tf-border-strong`) / #1c6b43 / #e0a21b | точка `::before` | `.du-row` `dataUpdates/DataUpdatesPage.css:9-12` | Своя точка вместо `.status-dot`: 8px и серый #8a918c, у эталона 7px и #626a65 |
| | «Не обновлялось больше N дней» | warn | бейдж | `DataUpdatesPage.tsx:68` | |
| | изменение номенклатуры: `added` «Новый/Новая», `removed` «Удалён/Снята», `changed` «Изменён/Изменена» | ok / error / warn | бейдж | `.nom-change-kind` `DataUpdatesPage.tsx:49-50,87,123,138` | |
| | «Сейчас», «Работает» | ok | бейдж на `<i>` | `DataUpdatesPage.tsx:179,211,218` | |
| **Агент (журнал подборов)** `agentLog/logRows.ts:9-12` | `searching` «поиск в базе», `ready` «готов к запуску», `running` «идёт», `waiting` «ждёт ответа», `done` «готово», `error` «сбой», `cancelled` «остановлен», `skipped` «пропущено» | точка **8px**: `done` — **#1e5b3c** (`--tf-green`), остальные — #626a65 | своя точка | `.alog-dot` / `.alog-dot.on` `agentLog/agentLog.css:14-15`, `AgentLogEntry.tsx:87` | `done` закрашен `--tf-green`, у эталонного ok — `--tf-ok` #1c6b43 |
| | итог модели: код / «без итога» / «сбой» / «идёт» и т.п. | ok → `<code>`; warn #7a4e00; bad #a32626; muted #5b635e 500; 12px/600 (13px в метриках) | текст | `.alog-state` `agentLog.css:48-51,85` | |
| | сравнение: «код совпал/разошёлся», «основная/тень права/ошиблась», «документы совпали/разошлись» | ok / warn / bad→error | точка, 12px, lh 1.4 | `span.alog-mark` `agentLog.css:54`, `AgentLogPage.tsx:170` | |
| | тень: «выключена» / модель | 8px #626a65 / #1e5b3c | точка | `AgentLogPage.tsx:131,138` | |
| | вердикт кандидата `fits`/`doubtful`/`no` → «подходит»/«возможно»/«не подходит» | #edf2ee/#1e5b3c; #fff3d6/#7a4e00; #f1f3f0/#5b635e; **12px**/600, padding 2px 8px | **свой бейдж** | `.ag-pill` `goods/agent/agent.css:134-138`, `AgentLogEntry.tsx:152` | Тот же вердикт в панели подбора — `.badge` 11px ok/warn/нейтр. (`goods/agent/ResultCard.tsx:16`) |
| **Агент (панель и справочный чат)** | уверенность `high`/`medium`/`low` → «высокая»/«средняя»/«низкая — проверьте код» | ok / warn / error | бейдж | `goods/agent/AgentEvidence.tsx:4-5,12` | |
| | «тот же товар» / «то же наименование» / «похожий товар», похожесть «N%» | ok / warn; % — нейтр. num | бейдж | `goods/agent/BaseCard.tsx:22,26` | |
| | документы `yes`/`maybe`/`no`/`market` → «нужно»/«возможно»/«не относится»/«для рынка» | ok / warn / нейтр. / нейтр. | бейдж | `goods/agent/DocumentsAnswer.tsx:10,14` | |
| | вердикт в чате | ok / warn / нейтр. | бейдж | `.rc-verdict` `home/ReferenceChat/Answer.tsx:16-17,112` | |
| | история чата: «ищет…/проверяет…», «ждёт ответа» / «не завершён» | #1e5b3c 600 / **#7a4e00** 600 (класс `bad`, но цвет warn) | текст | `.rc-state` `home/ReferenceChat/ReferenceChat.css:35-37`, `HistoryList.tsx:8-10` | |
| | «Чат <автор>» | info | бейдж | `HistoryList.tsx:64` | |
| **Сотрудник** | роль `admin`/`invoicer`/`translator` → «Администратор»/«Инвойсер»/«Переводчик» (`shared/types/user.ts:5-9`) | — | **select в строке**, не метка | `.emp-role` `employees/employees.css:3-12,19-20`, `EmployeesPage.tsx:147` | |
| | «Активен» / «Заблокирован» | ok / нейтральный (у заблокированного нет warn и error) | точка | `employees/EmployeesPage.tsx:152` | |
| | число смет | пилюля-кнопка 30px, border #5b635e, текст #1e5b3c 12px/600 | кнопка | `.emp-count` `employees.css:30-32` | |
| **Керамика** `ceramics/components/ResultsTable.tsx:18-25` | `FOUND_BY_MARK` «По марке» | ok | точка | `.status-dot` `ResultsTable.tsx:84` | таблица результата |
| | `AUTO` «Авто» | info | точка | | |
| | `NEED_REVIEW` «Проверить» | warn | точка | | |
| | `NOT_DETERMINED` «Не найдено»; `error` «Ошибка» | error | точка | | |
| | `pending` «Ожидает» | нейтральный | точка | | |
| | `running` «Анализ…» | info + мигание | точка | `.status-dot.cer-running` `ceramics.css:72` | |
| | длинные подписи с эмодзи: «✅ Найдено по марке», «🤖 Определено автоматически», «⚠ Требует проверки», «❌ Не определено», «✔ Проверено», «❌ Ошибка: …» | — | текст | `ceramics/lib/matchGroups.ts:139-150` | вторая система подписей для тех же статусов |
| | размер предположен | круг 15px #fff3d6/#7a4e00 | иконка | `.cer-flag` `ceramics.css:96` | |
| | источник довода (`mark_exact` «Марка», `ai` «ИИ», …) | ok / info / warn / нейтр. | бейдж | `.cer-source-tag` `ceramics/components/ResultDetails.tsx:20-27,151` | |
| | фильтр статусов | точка + число | сегмент | `MatchTab.tsx:225` | |
| **База документов** | запуск: «ошибка» / «полный» / «акты» | error / ok / нейтр. | бейдж `<i>` | `documentsBase/DocumentsBasePage.tsx:262` | |
| | сторона: «оба источника» / «только справка» / «только локальная база» | ok / warn / warn | бейдж | `DocumentsBasePage.tsx:207,297` | |
| | расхождение (5 типов) | `same`/`known` нейтр., остальные warn | бейдж | `DocumentsBasePage.tsx:202-206,307` | |
| | мера «нужно»/«возможно»/«не относится»/«для рынка» | ok / warn / нейтр. | бейдж | `DocumentsBasePage.tsx:200-201,326` | |
| | счётчики «нужно» | warn, если >0, иначе нейтр.; min-width 26px, num | бейдж | `.dbase-counts .badge` `documentsBase.css:49`, `DocumentsBasePage.tsx:259` | |
| | готовность: «Критерий выполнен» / «Пока нет» | ok / warn | точка | `DocumentsBasePage.tsx:219` | |
| | проверка актов `running`/`done`/`failed` → «Идёт»/«Завершена»/«Не удалась» | info / ok / error | точка | `documentsBase/LegalActsUpdates.tsx:86-90` | |
| | «внимательно», «с zakon.uchet.kz», «проверить N» | warn | бейдж | `LegalActsUpdates.tsx:63`, `LocalActs.tsx:45,101` | |
| **Сверка экспорта** `exportCheck/ExportCheckPage.tsx:17-18` | `ok` «✓ совпадает», `error` «✕ расхождение», `warn` «! проверьте», `skip` «не сверяется» | ok / error / warn / нейтр. | бейдж (глиф встроен в текст) | | |
| | итог: ok / warn / error | плашка ok-bg / warn-bg / error-bg; круг 28px: #1c6b43 / **#7a4e00** (warn-text как фон) / #a32626, глиф #fff 16px | плашка + иконка | `.ec-verdict` `ExportCheckPage.css:50-57` | |
| | ячейки и строки | #fef2f2/#a32626, #fff3d6/#7a4e00 (`!important` в `.ec-num`) | заливка | `ExportCheckPage.css:80-83,121-122,131-133` | |
| **Номенклатура** | антидемпинг: точно / возможно / приостановлено | #fef2f2/#a32626; #fff3d6/#7a4e00; #f1f3f0/#5b635e; **radius 8px**, padding 4px 8px (1px 8px в таблице) | своя плашка | `.nom-ad-chip` `directories/nomenclature/nomenclature.css:34-42,117` | |
| | «временно не применяется» | нейтр. | бейдж | `.dump-flag` `AntiDumpingPanel.tsx:47` | |
| | число мер | error | бейдж | `AntiDumpingPanel.tsx:30` | |
| | проверка кода `unknown`/`official` → «Нет в ТН ВЭД ЕАЭС»/«Есть в ТН ВЭД» | error (на фоне #fff) / ok | бейдж | `CodeCheck.tsx:12,93`, `CodeCheck.css:14` | |
| **Утильсбор** | вердикт yes / maybe / no | точка 10px: #1e5b3c / #e0a21b / #5b635e | точка у h2 | `.uf-verdict` `utilFee/utilFee.css:130-134` | |
| | платится за товар / упаковку / транспорт | 7px: #1e5b3c / #2c4f86 / #e0a21b | точка `::before` | `.uf-pay` `utilFee.css:67-70` | Цвета обозначают категорию, а не статус |
| **Действия пользователей** | «выполнено» / «нет прав» / «неверный пароль» / «отказ» | ok / error | точка | `userActions/UserActionsPage.tsx:94-95` | |
| **Главная** | «ждёт проверки» (админ) | 8px #c98a12 + кольцо 4px #f0d58a | своя точка | `.home-notice-dot` `home/HomePage.css:70` | |

#### Обход `.badge` / `.status-dot` — сводка

| Класс | Файл:строка | Форма | Отличия от эталона |
|---|---|---|---|
| `.directory-status:not(.status-dot)` | `shared/styles/verification-status.css:3-16` | плашка | min-height 24 (у эталона 22), padding 4px 8px (2px 8px), lh 1.1 (1.2); verified — green-soft/green вместо ok-bg/ok |
| `.ag-pill` | `goods/agent/agent.css:134-138` | бейдж | 12px (у эталона 11px); fits — green-soft/green вместо ok-bg/ok; `no` — текст #5b635e вместо #4f5752 |
| `.nom-ad-chip` | `nomenclature.css:34-42,117` | плашка | radius 8px вместо 999px |
| `.xs-dot` | `ReviewSheet.css:45-48` | точка | 6px; warn — #c98a12 (у эталона #e0a21b); changed — info |
| `.alog-dot` | `agentLog.css:14-15` | точка | 8px; on — #1e5b3c |
| `.du-row::before` | `DataUpdatesPage.css:9-11` | точка | 8px; нейтр. — #8a918c |
| `.tr-count i` | `translator.css:61` | точка | 9px |
| `.uf-verdict h2::before` | `utilFee.css:134` | точка | 10px |
| `.uf-pay::before` | `utilFee.css:68` | точка | 7px, цвета категорий |
| `.drawer-status button.active::before` | `drawer.css:69-70` | точка | 7px; review — #c98a12, verified — #1e5b3c |
| `.home-notice-dot` | `HomePage.css:70` | точка | 8px + кольцо |
| `.rs-state` | `ResultStep.css:97-100,175` | иконка в круге 16px | warn #e0a21b, todo #c98a12 — два разных жёлтых в одной колонке |
| `.rs-problem-icon` | `CalculationErrors.css:8-10` | иконка 18px | warn и todo — #c98a12 |
| `.ec-verdict-icon` | `ExportCheckPage.css:54-57` | иконка 28px | warn-фон #7a4e00 |
| `.alog-state`, `.rc-state`, `.dir-warn`, `.rs-counts`, `.drawer-state.dirty` | `agentLog.css:48-51`, `ReferenceChat.css:35-37`, `list-page.css:103`, `ResultStep.css:66-69`, `drawer.css:75` | цветной текст | 12–13px/600 |
| `.cer-flag` | `ceramics.css:96` | иконка 15px | warn |

Жёлтый для точек и иконок задан двумя токенами: `--tf-warn-dot` #e0a21b (status-dot, rs-state.warn, du-row, tr-count edited, uf-verdict maybe, uf-pay vehicle) и `--tf-ai` #c98a12 (xs-dot.warn, rs-problem-icon warn/todo, rs-state.todo, drawer-status review, home-notice-dot, ai-dot, рамка rp-price.todo).
Зелёный «ok» тоже двумя: `--tf-ok` #1c6b43 (status-dot.ok, badge.ok) и `--tf-green` #1e5b3c (alog-dot.on, drawer-status, ag-pill.fits, directory-status verified, uf-verdict yes).

Используется: `.badge` — 52 вхождения в 34 строках TSX, `.status-dot` — 25 вхождений в 20 строках.

### 4.2 Чипы, теги

| Чип | Файл:строка | Высота | Padding | Radius | Рамка | Фон / текст | Шрифт |
|---|---|---|---|---|---|---|---|
| ParamChips (сводка параметров, этап 2) | `goods/components/ReviewStep/ReviewStep.css:44-50`, `ParamChips.tsx:111-118` | строка min-height 40px | 0 16px между пунктами, разделитель 1px #eef0ed | — (не чипы: подпись 11px #5b635e над значением) | — | значение #17201b; пустое — #5b635e; обязательное пустое (дата, курс) — **#a32626** | значение 13px/400 num |
| Кнопка «Параметры» | `ReviewStep.css:51-52` | 30px | 0 12px | 8px | #e3e6e2 | #fff / #1e5b3c; hover и open — #edf2ee + рамка #1e5b3c | 12px/600 |
| Пилюли проблем `.rv-pchip` | `ReviewStep.css:104-110` | 28px | 0 12px | 999px | по тону | error, warn, neutral (см. 4.1) | 12px/500; точка 6px currentColor |
| `.cer-chip` | `ceramics/ceramics.css:119-122` | 28px | 0 12px | 999px | #e3e6e2; active — #1e5b3c | #fff / #4f5752; active — #edf2ee / #1e5b3c | 11px/600 |
| `.rc-steps > button` | `home/ReferenceChat/ReferenceChat.css:94` | auto (4+lh) | 4px 12px | 999px | #e3e6e2 | #fff / #4f5752 | 12px/600 |
| `.ag-chip` (количество в карточке товара) | `goods/agent/agent.css:74` | auto | 4px 8px | 999px | — | #f1f3f0 / #4f5752 | **13px/500** num |
| `.rp-chips span` (пошлина, НДС) | `goods/components/ResultStep/ResultStep.css:149` | auto | 4px 8px | **8px** | — | #f1f3f0 / #17201b | 12px num |
| `.rc-rates span` (ставки в чате) | `ReferenceChat.css:120` | auto | 2px 8px | 999px | — | #f1f3f0 / #4f5752 | 12px/600 num |
| `.tnved-picker-rates i` (ставки) | `directories/products/TnvedPicker.css:48` | 24px | 0 8px | 999px | #e3e6e2 | #fff / #17201b | 12px/500 num |
| `.sir-groups span` (группы СУР) | `directories/riskIndicators/RiskIndicatorsPanel.css:10` | auto | 1px 8px | 999px | — | #f1f3f0 / #4f5752 | 11px/**400** |
| `.drawer-field.pe-row > span em` | `directories/products/ProductEntryPanel.css:18` | lh 18px | 0 6px | 999px | — | #f1f3f0 / #4f5752 | 11px/600 |
| `.rp-row` (номер строки на фото) | `goods/components/RowPhotos/RowPhotos.css:24` | auto | 1px 8px | 999px | — | #edf2ee / #1e5b3c | 11px/600 |
| `.cer-combo-hint` | `ceramics.css:181` | auto | 1px 8px | 999px | — | #eef2fa / #2c4f86 | наследует |
| `.rc-share-current li` (кому открыт чат) | `ReferenceChat.css:232` | auto | 2px 4px 2px 12px | 999px | — | #edf2ee / #17201b | 12px |
| `.xs-ai` | `ReviewSheet.css:93` | auto | 1px 5px | **4px** | — | #f1f3f0 / #4f5752 | 11px/600 |
| `.cur-select-button b` (код валюты) | `shared/components/AppHeader/AppHeader.css:157` | auto | 2px 6px | **5px** | — | #f1f3f0 / #17201b | 11px/600, ls .02em |
| `.dump-codes button` (коды меры) | `nomenclature.css:69-72` | auto | 1px 6px | **5px** | #e3e6e2; позиция — пунктир, #7a4e00 | #fff / #17201b | mono 11px |
| `.tr-qa-chip` | `translator/translator.css:79` | auto | 4px 8px | 8px | — | #fff3d6 | наследует |

Радиусы чипов: 999px (12 видов), 8px (3: `rp-chips`, `nom-ad-chip`, `tr-qa-chip`), 5px (2), 4px (1). Размеры шрифта: 11, 12 и 13px.

### 4.3 Счётчики

| Счётчик | Файл:строка | Размеры | Цвета | Где |
|---|---|---|---|---|
| `.dir-count` | `shared/styles/list-page.css:25` | min-width 22px, padding 0 8px, lh 20px, radius 999px, 11px/600 num | #f1f3f0 / #4f5752 | заголовки страниц (`PageHead.tsx:21`), вкладки решений (`DecisionsPage.tsx:113`), НКТ (`NctBatchPage.tsx:216`), этапа 2 (`ReviewStep.tsx:306`), этапа 3 (`ResultStep.tsx:402`), сайдбар, фото, синонимы |
| `.dir-count` на вкладках керамики | `ceramics.css:19-20` | как выше | #fff / #5b635e; active — #edf2ee / #1e5b3c | |
| `.dir-count` во вкладке НКТ с предупреждением | `nct/nct.css:40` | как выше | #fff3d6 / #7a4e00 | |
| `.ec-tab span` | `exportCheck/ExportCheckPage.css:95-97` | min-width 22px, padding **0 6px**, lh **18px**, radius 999px, 11px/600, **не num** | **rgba(0,0,0,.06)**; active error / warn по тону | вкладки сверки |
| `.est-step-count` | `GoodsCalculator.css:39-40` | min-width **20px**, padding 0 6px, lh 18px, **12px**/600 num | warn / error | степпер |
| `.es-rail-button b` | `EstimatesSidebar.css:21` | min-width 16px, padding 0 4px, lh 15px, 11px/600 num, absolute | #1e5b3c / #fff | свёрнутый сайдбар |
| `.cer-seg-count` | `ceramics.css:68-69` | без пилюли | #5b635e 600 num; active — #17201b | фильтр статусов керамики |
| `.tr-filter-count` | `translator.css:111-112` | без пилюли | #5b635e 500 num; active — #4f5752 | фильтр сегментов |
| `.tr-count` | `translator.css:59-62` | точка 9px + `<b>` num | — | сводка сегментов |
| `.rp-counter` | `RowPhotos.css:18` | padding 4px 12px, 999px, 11px/600 num | rgba(0,0,0,.5) / #fff | фото |
| `.xs-tool i` | `ReviewSheet.css:103` | 12×12px, padding 0 2px | — | значки листа |

У неактивных вкладок `.dir-seg` (фон `--tf-chip` #f1f3f0, `list-page.css:44`) пилюля `.dir-count` имеет тот же фон #f1f3f0 и не видна. Исправлено только у керамики (`ceramics.css:19`): там фон #fff. В решениях, НКТ и на этапах 2–3 пилюля сливается с фоном.

### 4.4 Коды ТН ВЭД

Форматтер `shared/tnved/codes.ts:2-4`: `formatCode` разбивает только ровно 10 цифр («8471 30 000 0»), остальное оставляет как есть. Та же разбивка 4-2-3-1 скопирована ещё в трёх местах и работает и для префиксов: `spaced` (`documentsBase/LegalActsUpdates.tsx:8`, `documentsBase/LocalActs.tsx:8`), `groupCode` (`utilFee/UtilFeePage.tsx:25`), `formatMeasureCode` (`directories/nomenclature/antiDumping.ts:26-29`).
`CopyCode` (`shared/components/CopyCode/CopyCode.tsx`, `CopyCode.css:7-13`) показывает код через `formatCode`, а копирует только цифры. Стиль: mono, **.95em**, 400, ls 0, padding 1px 4px, radius 8px, значок 14px #5b635e с opacity .6; hover — фон #f1f3f0; после копирования значок #1e5b3c.
Базовое правило: `code, kbd { font-family: var(--tf-mono); font-weight: 400; letter-spacing: 0 }` (`base.css:99`).

| Место | Файл:строка | Шрифт | Размер | Вес | ls | Фон/отступ | Группы | Копирование |
|---|---|---|---|---|---|---|---|---|
| Таблицы справочников (`.dir-table`) | `list-page.css:82`; `NomenclaturePage.tsx:106`, `ProductDirectoryPage.tsx:97`, `DecisionsPage.tsx:132` | mono | 13px | 400 | 0 | CopyCode | да | CopyCode |
| Проверка кодов (список) | `CodeCheck.css:20`, `CodeCheck.tsx:92` | mono | наследует (.95em) | 400 | 0 | CopyCode; unknown/missing — #a32626 | да | да |
| Поле проверки кодов | `CodeCheck.css:3` | mono | 12px | — | — | textarea, фон #f1f3f0 | ввод как есть | — |
| Карточка решения (метрики) | `decisions/decisions.css:85`, `DecisionDrawer.tsx:126` | mono | 14px | **600** | 0 | CopyCode | да | да |
| Правка кода в карточке | `decisions.css:97,101` | mono | inherit | inherit | inherit | инлайн-поле 15ch | **без пробелов** | — |
| Отклонённые коды | `decisions.css:139` | mono (base) | inherit | 400 | 0 | — | formatCode | — |
| Выбор кода: список | `TnvedPicker.css:38` | mono | 12px | 400 | — | — | formatCode | — |
| Выбор кода: карточка | `TnvedPicker.css:45` | mono | 14px | 500 | 0 | — | formatCode | — |
| Окно справочника (смета) | `DirectoryPickerModal.css:27` | mono | 13px | 500 | — | — | formatCode | — |
| Лист проверки, колонка кода | `ReviewSheet.css:63`, `sheetCells.ts` | mono | 12px | 400 | — | — | formatCode | нет (значки справочника, ИИ, базы) |
| Результат, таблица | `ResultStep.css:116`, `ResultTable.tsx:142` | mono | 12px | 400 | 0 | CopyCode, ml −4px | да | да |
| Результат, панель строки | `ResultStep.css:146`, `RowPanel.tsx:92` | mono | **16px** | 500 | **.02em** | CopyCode | да | да |
| Сравнение СУР | `SirCompareModal.css:63,72` | mono | **11px** #5b635e | 400 | — | CopyCode | да | да |
| Подбор ИИ: строка кандидата | `agent.css:129`, `ResultCard.tsx:50` | mono | 14px | 500 | 0 | CopyCode | да | да |
| Подбор ИИ: предложенный код | `agent.css:167`, `ResultCard.tsx:126` | mono | **24px** | 500 | **.01em** | CopyCode | да | да |
| Документы для ввоза | `DocumentsAnswer.tsx:61` (класс `dl-code` без стилей) | mono | .95em | 400 | 0 | CopyCode | да | да |
| Код из файла (агент) | `agent.css:78` | mono | inherit | 500 | — | `<b>` | — | — |
| Справочный чат | `ReferenceChat.css:114-116`, `Answer.tsx:38,50,111`, `Thread.tsx:194` | mono | big 16 / small 12 / иначе .95em | 500 | 0 | CopyCode | да | да |
| Чат: навигация | `ReferenceChat.css:63,65` | **--tf-num** | 12px | **600** | — | — | formatCode | — |
| Чат: история | `ReferenceChat.css:34`, `HistoryList.tsx` | mono (base) | inherit (small) | 500 | 0 | — | formatCode | — |
| Журнал подборов | `agentLog.css:47,83`, `AgentLogPage.tsx:153`, `AgentLogEntry.tsx:57,86` | mono | 13px / 14px в метриках | 400 | 0 | — | formatCode | нет |
| Обновления данных (изменения) | `DataUpdatesPage.css:46` | **--tf-num** | inherit | 400 | — | — | formatCode | — |
| База документов, таблицы | `documentsBase.css:24`, `DocumentsBasePage.tsx:122,257`, `LocalActs.tsx:98`, `LegalActsUpdates.tsx:127,186` | **--tf-num** | 13px | **500** | — | — | formatCode / `spaced` | нет |
| База документов, заголовок панели | `documentsBase.css:62` | **--tf-num** | 16px | 600 | — | — | formatCode | — |
| Антидемпинг, коды меры | `nomenclature.css:69-72`, `AntiDumpingPanel.tsx:53` | mono | 11px | 400 | — | кнопка, рамка, radius 5px | `formatMeasureCode` | нет (по клику ищет код) |
| Утильсбор: таблица перечня | `utilFee.css:56`, `UtilFeePage.tsx:313` | **--tf-num** (td, не `<code>`) | inherit | — | — | — | `groupCode` | — |
| Утильсбор: вердикт | `UtilFeePage.tsx:134-165` | mono (base) | 16px (h2) | 400 | 0 | — | `groupCode` | нет |
| Утильсбор: ввод строк | `utilFee.css:197` | mono | inherit | — | — | ячейка-поле | ввод как есть | — |
| Сверка экспорта | `ExportCheckPage.css:135-136`, `ExportCheckPage.tsx:270-271` | mono | 13px #4f5752 | 400 | — | — | **без пробелов** (китайские коды) | нет |
| НКТ, колонка ТН ВЭД | `NctBatchPage.tsx:350`, `nct.css:75` | **inherit (Golos)** | 13px | 400 | — | поле `.nct-cell` | **без пробелов** | нет |

Итого: шрифтом `--tf-num` вместо `--tf-mono` выведены 6 мест (`ReferenceChat.css:65`, `DataUpdatesPage.css:46`, `documentsBase.css:24,62`, `utilFee.css:56`), Golos — 1 (НКТ). Размеры: 11, 12, 13, 14, 16, 24px и .95em. Веса: 400, 500 и 600. Letter-spacing: 0, .01em, .02em. Без группировки цифр: правка кода в решении, НКТ, сверка экспорта.

---

## 5. Поля и формы

### 5.1 Базовое поле (`shared/styles/base.css:94-120,126-166`)

- `input, textarea, select`: block, width 100%, margin-top **4px**, border 1px solid `--tf-border-strong` #8a918c, radius 8px, bg #fff, padding 6px 12px, цвет #17201b; шрифт наследуется (`font: inherit`) — 14px с line-height 1.5.
- Высота: 6 + **21** (14 × 1.5) + 6 + 2 = **35px**, а не 34px. Кнопки — 32px (6 + 20 + 6, `base.css:188-191`), поэтому поле с кнопкой в одном ряду на 3px выше.
- Focus: outline 2px rgba(30,91,60,.2) + рамка #1e5b3c (`base.css:119`).
- Disabled: стили есть только у `input:disabled` (bg #f1f3f0, текст #5b635e) и у `select:disabled`. У **`textarea:disabled` своего стиля нет**.
- **Placeholder в base не задан**, поэтому цвет — браузерный по умолчанию.
- Error / invalid: **базового стиля нет**.
- select: своя стрелка 12px #5b635e справа на 10px, padding-right 32px; hover — рамка #5b635e. В Chrome с `appearance: base-select` список — карточка radius 12px, пункты min-height 34px, padding 6px 12px, 13px (`base.css:136-160`).
- label: block, 12px/600 #4f5752 (`base.css:161-166`). Поле внутри label — 400 (`base.css:96`).

### 5.2 Текстовые поля, select, textarea: все варианты

| Вариант | Файл:строка | Высота | Padding | Рамка | Radius | Фон | Шрифт | Focus | Placeholder | Disabled / прочее |
|---|---|---|---|---|---|---|---|---|---|---|
| Базовое (вход, регистрация, подсказки) | `base.css:109-120`; `auth/LoginPage.tsx:36-37` | **35px** | 6px 12px | #8a918c | 8 | #fff | 14px | ring + green | браузерный | пароль: pr 70px (`auth.css:27`) |
| Панель `.drawer-field` (справочники, сотрудники, переводчик, импорт) | `shared/styles/drawer.css:41-57` | min 36px, по факту **37.5px** (8 + 19.5 + 8 + 2) | 8px 12px | **#8a918c** | 8 | #fff | 13px/400 | ring + green | **#626a65** (`--tf-faint`) | disabled — #f1f3f0, текст #4f5752, opacity 1; hover — #5b635e; textarea lh 1.4 |
| Поиск `.dir-search input` | `list-page.css:41-43` | 32px | 0 12px 0 32px | **#e3e6e2** | 8 | #fff | 13px | ring + green | #5b635e | — |
| Журнал: дата и select | `agentLog/agentLog.css:25-29` | 32px | 0 12px | #e3e6e2 | 8 | #fff | 13px | ring + green | — | дата 142px, select 170–240px |
| Керамика `.cer-field` | `ceramics.css:30-34,188` | 32px; textarea — auto | 0 12px; textarea 8px 12px | #e3e6e2 | 8 | (base #fff) | 13px | ring + green | браузерный | требуется — рамка #e0a21b + фон #fff3d6 (`ceramics.css:134`) |
| Керамика, combobox типа | `ceramics.css:167-171` | 32px | 0 32px 0 12px | #e3e6e2 | 8 | #fff | 13px/**500** | ring + green | #5b635e | hover #5b635e |
| Решения `.dc-field` | `decisions.css:123-125` | min 36px (36.2) | 8px 12px | #e3e6e2 | 8 | #fff | 13px, lh 1.4 | ring + green | браузерный | — |
| Решения, инлайн-правка | `decisions.css:93-102` | auto | 2px 6px | transparent; hover #e3e6e2 | 8 | transparent → #fff | inherit | ring + green | — | `[aria-invalid]` — рамка #a32626 |
| Проверка кодов (textarea) | `CodeCheck.css:3-4` | min 96px | 8px 12px | #e3e6e2 | 8 | **#f1f3f0** | mono 12px, lh 1.45 | **outline none + shadow 0 0 0 3px ring** | — | — |
| Выбор кода ТН ВЭД | `TnvedPicker.css:5-17` | **36px** | 0 12px | #e3e6e2 | 8 | #fff | 13px | ring + green | #5b635e | — |
| ТРОИС, правка знака | `TrademarksPage.css:17` | **28px** | 0 8px | #e3e6e2 | 8 | (base) | 12px | base | — | — |
| База документов, select версии | `documentsBase.css:67` | 32px | pt/pb 0, по бокам base 12px | #8a918c (base) | 8 | — | num 13px | base | — | — |
| База документов, предложение кода | `documentsBase.css:153` | 28px | 4px 8px | #8a918c (base) | 8 | — | num 13px | base | — | width 16ch |
| Сотрудники: пароль, роль | `employees/employees.css:3-12,19-22` | **36px** | 0 12px | #e3e6e2 | 8 | #fff | 13px | outline none + shadow 3px | — | роль disabled — #f1f3f0 / #5b635e |
| Сотрудники: имя и email в строке | `employees.css:27-28` | 32px | 0 8px | #e3e6e2 | 8 | (base) | **12px** | outline none + shadow 3px | — | — |
| Агент, наименование (textarea) | `goods/agent/agent.css:192-193` | min 52px | 8px 12px | #e3e6e2 | 8 | #fff | 13px/**600** | ring + green | — | — |
| Агент, сообщение (textarea) | `agent.css:203-205` | min 56, max 160 | 8px 52px 8px 12px | #e3e6e2 | 8 | #fff | 13px | outline none + shadow 3px | — | disabled — фон #f6f7f5 (`--tf-bg`) |
| Старые таблицы калькулятора `.goods-page table input/select` | `goods/calculator/calculatorPage.css:65-84` | **≈18.65px** (2 + 12.65 + 2 + 2) | 2px 4px | #8a918c | **3px** | #fff | **11px**, lh 1.15 | ring + green | — | Действует на любое поле внутри таблицы на странице сметы, в том числе на редактор jspreadsheet; на этапе 2 шрифт исправлен через `font: inherit` (`ReviewSheet.css:88`) |
| Шапка сметы: клиент, дата | `GoodsCalculator.css:13-15` | 36px | 8px 8px | #8a918c | 8 | — | 12px | base | — | подпись 11px/600 #5b635e; кнопка рядом — min-height **33px** |
| Бюджет: сумма | `BudgetTool.css:7-10` | 30px | 0 40px 0 8px | #e3e6e2 | 8 | #fff | 13px/**600** справа, num | ring + green | #5b635e | суффикс 12px |
| Бюджет: диапазон | `BudgetTool.css:30-31` | 30px | 0 8px | #e3e6e2 | 8 | — | 13px справа | outline none + shadow 3px | — | — |
| Составное поле `.rs-joined` | `ResultStep.css:24-25`, `SirControls.css:8-12` | 100% группы | 0 4px 0 12px | 0 (рамка у группы) | — | transparent | 13px num | outline none | — | invalid — рамка группы #a32626 |
| Страна СУР | `SirControls.css:12-13` | 30px × 40px | 0 6px | transparent; hover и focus #e3e6e2 | 8 | transparent | 13px/600, uppercase | рамка #e3e6e2 (без зелёной) | — | invalid — #a32626 |
| Цена в панели строки | `ResultStep.css:151-155,182` | **38px** | 0 52px 0 16px | #e3e6e2 | 8 | — | **14px** num; edited — 600 | ring + green | — | todo — рамка #c98a12 + фон #fff3d6 |
| ИТП в итогах | `ResultSummary.css:63-64` | 32px | 4px 8px | #e3e6e2 | 8 | #fff | 13px справа | ring + green | — | — |
| Параметры этапа 2 `.rv-param` | `ReviewStep.css:70-86,151` | **30px** | 0 8px | #e3e6e2 | 8 | #fff | 13px/**500** справа, num | ring + green, offset 0 | #5b635e 400 | ширина: 120 / дата 132 / страна 160 / узкое 52; импорт — 72 (`ImportStep.css:33`) |
| Чат, ввод | `ReferenceChat.css:173-180` | min 34px | 8px 2px | 0; у обёртки #e3e6e2, **radius 12px** | обёртка 12 | transparent | 13px, lh 1.45 | у обёртки ring + green (`:focus-within`) | — | — |
| Чат, поиск получателя | `ReferenceChat.css:235-236` | **34px** | 0 12px | #e3e6e2 | 8 | — | 13px | ring + green | — | без значка |
| НКТ, ячейка `.nct-cell` | `nct/nct.css:75-79,86,107` | **26px** | 0 6px | transparent; hover #e3e6e2 | **4px** | transparent → #fff | 13px; наименование — 500 | ring + green | — | disabled — #4f5752; замечание — рамка #a32626 + фон #fef2f2 |
| НКТ, инлайн | `nct.css:189-190` | 32px | base 6px 12px (у поля шириной 64px) | #8a918c | 8 | — | num | base | — | — |
| Утильсбор, фильтры | `utilFee.css:10-13,193,210` | 32px | input 0 12px; select **0 8px** | #e3e6e2 | 8 | #fff | 13px | ring + green, offset 0 | — | — |
| Утильсбор, калькулятор | `utilFee.css:115-119,181` | 32px | 0 12px | #e3e6e2 | 8 | #fff | 13px | ring + green | — | — |
| Утильсбор, ячейки таблицы | `utilFee.css:196-199,209,217` | 36px | 0 12px | 0 | 0 | transparent | inherit num; код — mono | **outline 2px solid #1e5b3c, offset −2px** | #5b635e **italic**, 12px | — |
| Шапка: подсказки, правка | `AppHeader.css:119-120` | 36px | base | #8a918c | 8 | — | 14px/600; textarea 14px, lh 1.55 | base | — | — |
| Шапка: выбор валюты (кнопка-select) | `AppHeader.css:155-159` | **36px** | 0 8px | #e3e6e2 | 8 | #fff | 13px | button focus-visible | — | hover и open — #5b635e |

Сводка по рамкам: **#8a918c** (`--tf-border-strong`) — base, drawer, старые таблицы калькулятора, шапка сметы, подсказки, НКТ-инлайн, база документов. **#e3e6e2** (`--tf-border`, по комментарию в base.css — рамка карточки) — ещё примерно 25 вариантов: поиск, параметры, сотрудники, керамика, решения, бюджет, утильсбор и т.д.
Высоты: 18.65 / 26 / 28 / 30 / 32 / 34 / 35 / 36 / 36.2 / 37.5 / 38px.
Focus — 4 варианта: (A) outline 2px ring + зелёная рамка; (B) outline none + box-shadow 0 0 0 3px ring — `CodeCheck.css:4`, `employees.css:12,28`, `BudgetTool.css:31`, `agent.css:204`, `translator.css:71`; (C) outline 2px solid #1e5b3c, offset −2px — `utilFee.css:198`; (D) без своей рамки (`.rs-joined`, чат).
Кроме того, правила `:focus-visible { outline: 2px solid #1e5b3c; outline-offset: 2px }` на `.directory-page` (`list-page.css:20`), `.rs-step` (`ResultStep.css:15`), `.rv-step` (`ReviewStep.css:17`) и `.es-sidebar` (`EstimatesSidebar.css:14`) имеют ту же специфичность (0,2,1), что и стили `:focus` у вложенных полей. Какой фокус покажется, решает порядок подключения файлов.

### 5.3 Чекбоксы и радио

Нативные, `accent-color: #1e5b3c`.

| Размер | Где |
|---|---|
| 14px | `ExcelPreview.css:25`, `ReviewSheet.css:50-51` (появляется при наведении, opacity 0 → 1) |
| 15px | `nct.css:56` (чекбокс), `nct.css:225` (радио единиц) |
| 16px | `list-page.css:49`, `ceramics.css:39`, `decisions.css:66`, `DirectoryTransfer.css:15`, `agent.css:177`, `ResultStep.css:46`, `ReviewStep.css:125`, `ReviewSheet.css:71`, `ReferenceChat.css:240`, `utilFee.css:21`, `DataUpdatesPage.css:66` (радио-карточки, focus `0 0 0 3px ring` на карточке) |
| 18px | `ResultStep.css:188` (включить строку в расчёт) |
| **без стиля** | `directories/trademarks/TrademarksPage.tsx:61` («Логотипы без надписи»): правила для `.tm-filters input` нет, поэтому применяется base — width 100%, display block, margin-top 4px, padding 6px 12px, рамка |
| старые таблицы | `calculatorPage.css:86-93`: width auto, margin 0 4px 0 0 |

Радио-группы выполнены сегментами `.dir-seg` с `role="radiogroup"` (`list-page.css:44-47`): высота кнопки 26px, padding 0 12px, 13px/500; active — #fff, 600, shadow-1. Используются в 14 местах (`DirectoryToolbar`, `StatusToggle`, `BudgetTool`, `SirControls`, `ParamChips`, `ReviewStep`, `ImportStep`, `SirCompareModal`, `NctBatchPage`, `TranslatorDocumentPage`, `DecisionsPage`). Отдельно: `.uf-options button::before` — нарисованное радио 14px, рамка 1.5px #e3e6e2 (`utilFee.css:173`); нативные радио — `DataUpdatesPage.tsx:178,209`, `nct/SettingsDrawer.tsx:129`.
Переключателей (switch, `role="switch"`) в проекте нет.

### 5.4 Загрузка файлов

| Вариант | Файл:строка | Вид | Размеры | Состояния |
|---|---|---|---|---|
| `DropZone` | `shared/components/DropZone/DropZone.css:3-26`, `DropZone.tsx:30-40`; используется: `ceramics/components/MatchTab.tsx:180`, `goods/components/ImportStep/ImportStep.tsx:53`, `nct/InvoiceImport.tsx:80`, `translator/UploadDrawer.tsx:74` (compact) | зона, пунктир **1.5px #8a918c**, radius 12px, фон — сетка листа | min-height 360px, padding 40px 24px; compact — 170px, 24px 16px; иконка в круге 48px (compact 40px), #edf2ee / #1e5b3c; заголовок 16px/600 (compact 13px), подсказка 13px (compact 12px); шаги — кружки 22px с номером | hover и dragging — сетка #b8d3c1, фон #edf2ee, рамка #1e5b3c; focus-within — outline 2px ring, offset 2px; busy — `cursor: progress`. Подпись — через `aria-label` |
| Сверка экспорта `.ec-drop` | `exportCheck/ExportCheckPage.css:14-22`, `ExportCheckPage.tsx:132,138` | своя зона, пунктир **1.5px #e3e6e2**, **radius 8px** | min-height 66px, padding 12px 16px; заголовок 13px/600 uppercase #5b635e | hover и focus-within — #1e5b3c + #edf2ee; заполненная — одна строка, padding 7px 14px |
| Кнопка-label `.secondary` + скрытый input | `.cer-file-button` (`ceramics.css:45-47`, 32px), `.dc-file` (`decisions.css:62-63`), `.kz-file` (`KzListPanel.css:2-5`, 32px, min-width 128px), `.nct-file` (`nct.css:176-187`, 32px) | вторичная кнопка | 32px | `.disabled` — opacity .6 или .7 |
| Главная кнопка `.dir-transfer-file` | `DirectoryTransfer.css:17-20` | зелёная #1e5b3c / #fff | 32px | busy — opacity .7 |
| Ссылка `.du-file-link` | `DataUpdatesPage.css:31-34` | пунктирное подчёркивание, 12px #5b635e | — | — |
| Скрытый input + программный клик | `goods/agent/AgentPanel.tsx:360`, `ReviewStep.tsx:398` (`display: none`), `.rc-attach` (`ReferenceChat.css:178`) | значок | — | — |
| Без обёртки | `DataUpdatesPage.tsx:78`, `DirectoryTransfer.tsx:75`, `KzListPanel.tsx:61,65`, `RiskIndicatorsPanel.tsx:120`, `SettingsDrawer.tsx:69` | вложены в label-кнопки выше | | |

### 5.5 Поиск

Всего 17 полей `.dir-search`: значок `SearchIcon` 16×16 (`shared/components/icons.tsx:4`) стоит absolute на 10px слева, поле 32px, рамка #e3e6e2. Отдельно — поля без `.dir-search`.

| Поле | Файл:строка | `type="search"` | Значок | Очистка | Ширина / примечание |
|---|---|---|---|---|---|
| Справочники (тулбар) | `directories/components/DirectoryToolbar.tsx:15-17` | да | да | нативный «×» браузера | flex 1 1 280px (`productDirectory.css:12`) |
| Номенклатура | `directories/nomenclature/NomenclaturePage.tsx:84-86` | да | да | нативный | flex 1 1 auto |
| ТРОИС | `TrademarksPage.tsx:60` | да | да | нативный | flex 1 1 240px; `.tm-filters label` делает её inline-flex |
| База документов | `documentsBase/DocumentsBasePage.tsx:85-88` | да | да | нативный | 0 1 360px |
| Локальные акты, строки | `LocalActs.tsx:86-88` | да | да | нативный | 0 1 320px |
| Сайдбар смет | `EstimatesSidebar.tsx:52-54` | да | да | нативный | только если смет больше 5 |
| Этап 3 | `ResultStep.tsx:410-412` | да | да | нативный | 0 1 260px |
| Этап 2 | `ReviewStep.tsx:378-380` | да | да | нативный | 0 1 220px, min 160px |
| Керамика, база | `ceramics/components/BaseTab.tsx:89-91` | **нет** | да | нет | 0 1 300px |
| Решения | `DecisionsPage.tsx:106-108` | **нет** | да | нет | 0 1 280px |
| Окно справочника | `DirectoryPickerModal.tsx:105-108` | **нет** | да | нет; справа спиннер 16px, pr 36px | — |
| Фото строки | `RowPhotos.tsx:119` | **нет** | да | нет | — |
| НКТ, строки | `NctBatchPage.tsx:208-210` | **нет** | да | нет | 0 1 300px |
| НКТ, ОКТРУ | `nct/OktruPicker.tsx:113-116` | **нет** | да | нет | Enter выбирает первый |
| НКТ, единицы (combobox) | `nct/SettingsDrawer.tsx:139-143` | **нет** | да | нет | `role="combobox"` |
| Переводчик, документ | `TranslatorDocumentPage.tsx:285-288` | **нет** | да | **своя кнопка** `.icon-button.ghost.sm` 28px «×», pr 36px (`translator.css:109-110`) | 0 1 320px |
| Переводчик, список | `TranslatorPage.tsx:43-45` | **нет** | да | нет | — |
| Чат, поделиться | `ShareDialog.tsx:81`, `ReferenceChat.css:235` | да | **нет** | нативный | 34px, без `.dir-search` |
| Выбор кода ТН ВЭД | `TnvedPicker.css:5-17` | — | **нет** | — | 36px |
| Утильсбор, код | `utilFee.css:10-12` | — | **нет** | — | 300px, 32px |
| Combobox керамики и стран | `ceramics.css:167`, `ReviewStep.css:74-80` | — | нет (стрелка) | — | 32px / 30px |

Стили `::-webkit-search-cancel-button` нигде не заданы. Поэтому у 9 полей `type="search"` браузер рисует свой «×», у 8 полей `.dir-search` без этого типа очистки нет, а у одного (переводчик) — своя кнопка.

### 5.6 Числа и даты

- `NumberField` (`shared/components/NumberField/NumberField.tsx:12-21`): обычный `<input inputMode="decimal">` без своего класса и своего CSS. Шрифт `--tf-num` приходит через `base.css:104`. Вид берёт от контейнера: в параметрах этапа 2 — `.rv-param input` 30px (`ParamChips.tsx:99-101`, подпись — только `aria-label`, единица — абсолютный `<i>` 12px #5b635e). Без фокуса показывает «66 974,8», при вводе — без пробелов.
- Числовые поля с собственной разметкой: `.budget-input` (30px), `.rp-price-field` (38px), `.rs-itp` (32px), `.rs-joined` — разные высоты.
- `type="date"`: журнал подборов 32px, 142px (`AgentLogPage.tsx:73-75`, `agentLog.css:25-27`); действия пользователей (`UserActionsPage.tsx:63-65`, те же классы `.alog-*`); параметры этапа 2 — 30px, 132px (`ParamChips.tsx:141`); шапка сметы — 36px (`GoodsEstimatesPage.tsx:136`). Подпись: `aria-label` «С» и «По», в журнале — текст слева.

### 5.7 Редакторы

- tiptap (`translator/SegmentEditor.tsx:2-7,57`): `.tr-editor` (`translator.css:70-73`) — min-height 2.8em, padding 8px 12px, рамка #e3e6e2, radius 8px, bg #fff; focus — рамка #1e5b3c + **box-shadow 0 0 0 3px ring** (вариант B). Сегмент без редактора `.tr-seg-target.editable:focus-visible` — outline 2px ring, offset −2px (`translator.css:65`).
- jspreadsheet: редактор ячейки — `<input>` внутри `td.editor`. Библиотека задаёт `border: 0`, radius 0, padding 0 (+4px слева), фон transparent (`node_modules/jspreadsheet-ce/dist/jspreadsheet.css:202-214,366-369`). Проект добавляет `td.editor { padding: 0 !important }` и `input { font: inherit }` (`ReviewSheet.css:87-88`). Выделение — inset 2px #1e5b3c (`shared/styles/sheet.css:43-46`), маркер угла 7px. Типы колонок: `text` и `checkbox` (`ReviewSheet/sheetModel.ts:11`, `ImportStep/ExcelPreview.tsx:82-84`). В предпросмотре импорта все колонки только для чтения.
- contentEditable вручную нигде не используется.

### 5.8 Подписи полей

| Способ | Где | Стиль |
|---|---|---|
| `<label>` обёрткой, текст сверху (base) | вход и регистрация (`LoginPage.tsx:36-37`) | 12px/600 #4f5752, у поля margin-top 4px |
| `.drawer-field`: span сверху, справа `em` с подсказкой, `.req` — звёздочка #a32626 | панели справочников и сотрудников, переводчик (19 мест) | grid gap 6px, 12px/**500** #4f5752; em — 11px #5b635e |
| `.cer-field`: текст и «*» без цвета | керамика (`ProductForm.tsx:33-38`) | grid gap 4px, 12px/500 #4f5752 |
| `.dc-field-head` | карточка решения | 12px/500, min-height 26px |
| `.estimate-bar-fields label` | клиент и дата сметы | column gap 4px, **11px/600 #5b635e** |
| Подпись слева, поле справа в строке | `.rv-param` (13px #4f5752), `.alog-period` / `.alog-select` (12px/500, gap 8px) | — |
| Только placeholder + `aria-label` | все поля поиска, `NumberField` в параметрах, `.nct-cell`, ячейки утильсбора, сотрудники, `DropZone` | — |

Обязательность отмечена двумя способами: `.req` красным (#a32626) в панелях и «*» цветом текста в керамике.

### 5.9 Ошибки

| Класс | Файл:строка | Вид | Цвет и размер | Позиция | Мест |
|---|---|---|---|---|---|
| `.error` | `base.css:178` | текст | #a32626, 13px, margin 0 | под формой | 7 (вход, регистрация, керамика) |
| `.banner.error` | `shared/styles/app-shell.css:18-46` | **плавающий тост** fixed справа 16px, сверху 64px, max 420px | #fef2f2, рамка #f1c9c9, #a32626, 13px, тень pop, «×» 16px | поверх страницы | 19 |
| `.nct-banner.error` | `nct.css:19-22` | плашка в потоке | #fef2f2, рамка #f1c9c9, #a32626, **12px/500**, lh 1.45 | в странице | 5 |
| `.dir-transfer-error` | `DirectoryTransfer.css:22` | плашка | #fef2f2 / #a32626, 12px/600, padding 8px 12px, без рамки | в панели | 20 |
| `.dc-error` | `decisions.css:59` | плашка | 12px/600, без рамки | в панели | 4 |
| `.ag-error` | `agent.css:157` | плашка | **13px**/600 | панель подбора | 5 |
| `.xp-error` | `ExcelPreview.css:37` | плашка | 13px/600, padding **8px 10px**, margin 12px | | 2 |
| `.sc-error` | `SirCompareModal.css:15` | плашка | 13px/**400** | | 1 |
| `.rc-error` | `ReferenceChat.css:154` | плашка | 13px/600 | | 3 |
| `.home-state.error` | `HomePage.css:104` | плашка, рамка #f1c9c9, radius 12px | 13px | | 1 |
| `.drawer-error` | `drawer.css:74-76` | текст в подвале панели | 12px/600 | рядом с кнопками | 1 |
| `.emp-estimates-error` | `employees.css:44` | текст | 13px/600, margin-top 16px | | 1 |
| `.dc-field-error` | `decisions.css:127` | текст у поля | **11px** | под полем | 2 |
| `.rp-field-error` | `ResultStep.css:180` | текст | наследует размер | | 3 |
| `.nct-error-text` | `nct.css:149` | текст | наследует | | 2 |
| `.ec-list.error` | `ExportCheckPage.css:88` | список-плашка | #fef2f2 / #a32626 | | 1 |
| `.tr-toast.error` | `translator.css:89` | тост снизу справа | фон #a32626, текст #fff, 12px | | — |

Состояние ошибки у самого поля — 5 разных записей: `.dc-inline-input[aria-invalid]`, `.sir-country.invalid`, `.rs-joined.sir-custom.invalid` (рамка #a32626), `.nct-cell.remark` (рамка #a32626 + фон #fef2f2), а также предупреждения `.cer-need` (#e0a21b + #fff3d6) и `.rp-price.todo` (#c98a12 + #fff3d6). `aria-invalid` выставлен только в 4 полях (`DecisionDrawer.tsx:125,131`, `SirControls.tsx:44,93`).

---

## 6. Остальные компоненты

Пути — от `frontend/`. Токены (`src/shared/styles/base.css:71-82`): `--tf-radius-sm` 4px, `--tf-radius` 8px, `--tf-radius-card` 12px; `--tf-shadow-1` `0 1px 2px rgba(23,32,27,.08)`, `--tf-shadow-pop` `0 12px 32px rgba(23,32,27,.14)`, `--tf-shadow-modal` `0 20px 60px rgba(23,32,27,.22)`; `--tf-overlay` `rgba(20,30,24,.35)` (`base.css:69`); `--z-dropdown` 40, `--z-header` 60, `--z-overlay` 70, `--z-toast` 100.

Общий итог по повторным реализациям:

| Что | Общий компонент | Сколько раз используется общий | Своих реализаций |
|---|---|---|---|
| Модальное окно | `Modal` (`src/shared/components/Modal/Modal.tsx`) | 3 | 1 полноценная (`RowPhotos`) + `PhotoLightbox` со своей рамкой |
| Боковая панель | `Drawer` (`src/shared/components/Drawer/Drawer.tsx`) | 15 | 4 (`RowPanel .rp`, `AgentPanel .ag-panel`, `EstimatesSidebar .es-panel`, `.rc-history` на узком экране) |
| Выпадающее меню / поповер | нет общего компонента | — | 19 отдельных стилей, логика «щелчок мимо + Esc» написана заново в 13 файлах |
| Вкладки / сегменты | CSS-класс `.dir-seg` (`src/shared/styles/list-page.css:44-47`) | 24 | 2 (`.cer-tabs a`, `.est-steps`) |
| Всплывающее сообщение (тост) | CSS-класс `.banner` (`src/shared/styles/app-shell.css:18-47`) | 22 вхождения в 16 файлах | 3 (`.tr-toast`, `.nct-toast`, `.code-notice`) |
| Сообщение об ошибке в блоке | нет общего | — | 8 стилей в рамке + 6 текстовых |
| Подтверждение | нет | — | `window.confirm` — 31 вызов в 18 файлах |
| Индикатор прогресса | нет общего | — | 5 |
| Пагинация | нет общего | — | 2 схемы, 6 мест |

---

### 6.1 Навигация

#### Шапка `AppHeader` (общий компонент, `src/shared/components/AppHeader/`)

| Элемент | Файл:строка | Значения |
|---|---|---|
| `.app-header` | `AppHeader.css:3-18` | min-height 56px; padding 8px 24px (≤900px: 8px 16px, `:145`); column-gap 28px (≤900px: 12px), row-gap 4px; border-bottom 1px `--tf-border`; bg `--tf-card`; z-index `--z-header` (60) |
| Пункт меню / summary группы | `AppHeader.css:26-40` | padding 8px 12px (≤560px: 6px 8px, fs-md, `:150`); radius 8px; fs-base 14px, weight 500; hover bg `--tf-chip`; active bg `--tf-green-soft`, weight 600 (`:43`) |
| Выпадашка группы `.app-menu-pop` (`<details>`) | `AppHeader.css:47-59` | top calc(100% + 8px); min-width 220px; padding 6px; border 1px `--tf-border`; radius 12px; bg card; shadow-pop; z 40 |
| Пункт выпадашки | `AppHeader.css:61-70` | padding 8px 12px; radius 8px; fs-md 13px, 500 (у пунктов верхнего меню — 14px) |
| Конвертер валют `.app-header-converter` | `AppHeader.css:84` | width 380px, max-width calc(100vw - 32px); padding 16px; radius 12px; shadow-pop; z 40 |
| Список валют `.cur-list` | `AppHeader.css:160` | left/right 14px; padding 6px; radius 12px; shadow-pop; z-index 2 (не токен); пункт 8px 8px (`:164`); бейдж кода radius 5px (`:157`, не токен) |
| Кнопка «Справочник» | `AppHeader.css:99` | height 36px; padding 0 12px (≤560px: 0 8px); radius 8px; border 1px |
| Аватар | `AppHeader.css:126-138` | 36×36px, radius 50%, border 1px, fs-sm |
| Панель «Справочник» | `HintsPanel.tsx:56` | общий `Drawer` |

Механизм: выпадашки шапки — `<details>`; закрытие щелчком мимо и Esc — свой обработчик (`AppHeader.tsx:64-77`), у конвертера — ещё один (`RatesConverter.tsx:83-92`).

#### Боковые панели навигации

| Компонент | Файл:строка | Значения |
|---|---|---|
| `EstimatesSidebar` закреплённый `.es-sidebar` | `src/features/goods/components/EstimatesSidebar/EstimatesSidebar.css:6-13` | flex 0 0 272px; border-right 1px; bg card |
| Узкая полоса `.es-rail` | `EstimatesSidebar.css:17` | 60px; z-index `--z-dropdown` (40) — токен выпадашек на полосе; кнопка 48px, radius 8px (`:18`) |
| Выезжающий список `.es-panel` (role="dialog", `EstimatesSidebar.tsx:92`) | `EstimatesSidebar.css:22` | absolute, left 100%; width 320px; shadow-pop; анимация .14s; ≤760px — fixed, width min(320px, 86vw), без затемнения (`:71`) |
| Пункт сметы | `EstimatesSidebar.css:39-48` | padding 8px 12px; radius 8px; hover `--tf-chip`; active `--tf-green-soft` |
| Шапка списка | `EstimatesSidebar.css:27` | min-height 56px; padding 12px 12px 8px 16px |
| История чата `.rc-history` | `src/features/home/ReferenceChat/ReferenceChat.css:15` | колонка 270px (`:13`); ≤900px — поповер absolute top 64px, right 12px, width min(300px, calc(100% - 24px)), radius 12px, shadow-pop, z-index 6 (`:198`) |
| Карта ответа `.rc-nav` | `ReferenceChat.css:50-51` | absolute, z-index 2; при наведении width 300px, padding 8px, shadow-pop |
| Этапы сметы `.est-steps` | `src/features/goods/calculator/GoodsCalculator.css:18-38` | обычный: padding 4px, border 1px, radius 8px, кнопка 34px, 0 16px 0 8px; `.compact`: gap 20px, кнопка 30px, 0 12px 0 6px, номер 20×20 |

Ссылка «назад» в `PageHead` — 2 вида для одного действия: `.nct-crumb` (`src/features/nct/nct.css:8`: height 28px, padding 0 10px 0 6px, иконка-шеврон) и `.secondary.tr-back` (`src/features/translator/translator.css:19`: height 32px, текст «← Все документы»).

#### Выпадающие меню и поповеры (общего компонента нет)

| # | Где | Компонент | Файл:строка | Механизм | width | padding | radius | z-index | Пункт меню |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Шапка | `.app-menu-pop` | `AppHeader.css:47` | `<details>` | min 220px | 6px | 12px | 40 | 8px 12px, r 8px |
| 2 | Шапка | `.app-header-converter` | `AppHeader.css:84` | `<details>` | 380px | 16px | 12px | 40 | — |
| 3 | Шапка | `.cur-list` | `AppHeader.css:160` | состояние | left/right 14px | 6px | 12px | 2 | 8px 8px |
| 4 | Результат «⋯» | `.rs-menu` (`ResultMenu`) | `src/features/goods/components/ResultStep/ResultStep.css:40` | `<details>` + свой обработчик (`ResultMenu.tsx:28-29`) | 310px | 6px | 12px | 40 | 8px 12px, r 8px (`:43`) |
| 5 | Проверка «⋯» | `.rv-menu` | `src/features/goods/components/ReviewStep/ReviewStep.css:118` | `<details>` + свой обработчик (`ReviewStep.tsx:292-293`) | 240px | 6px | 12px | 40 | 8px 12px, r 8px (`:121`) — копия `.rs-menu`, отличается только ширина |
| 6 | Подбор кода «⋯» | `.ag-menu-list` | `src/features/goods/agent/agent.css:48` | `<details>` + свой обработчик (`AgentPanel.tsx:165`) | min 250px | 6px | **8px** | **5** | height 34px, 0 12px |
| 7 | Параметры расчёта / «Откуда читать» | `.rv-params-form` (`ParamChips`, `SourceSettings`) | `ReviewStep.css:58`; `ImportStep.css:26` | состояние + обработчики (`ParamChips.tsx:89-90`, `ImportStep.tsx:113-114`) | 360px / 380px | 6px | 12px | 40 | строка min-height 38px (40px в `ImportStep.css:27`) |
| 8 | Страна | `.rv-combo-list` | `ReviewStep.css:77` | состояние | 240px, max-h 260px | 4px | 12px | **2** | min-height 32px, 0 12px |
| 9 | Колонка файла | `.xp-menu` (`ColumnFieldMenu`) | `src/features/goods/components/ImportStep/ColumnFieldMenu.css:2` | fixed + обработчики (`ColumnFieldMenu.tsx:43-46`) | — | 4px | 12px | **70** (`--z-overlay`) | min-height 32px, 6px 12px |
| 10 | Антидемпинг | `.dump-menu` (`AntiDumpingChooser`, role="dialog") | `src/features/goods/components/ResultStep/AntiDumpingChooser.css:8` | fixed + обработчики (`AntiDumpingChooser.tsx:39-42`) | — | **12px** | **8px** | **70** | 6px 8px, fs-xs 11px (`:15`) |
| 11 | Тип керамики | `.cer-combo-list` (`TypeCombo`) | `src/features/ceramics/ceramics.css:174` | fixed | по полю | 4px | 12px | **70** | min-height 34px, 6px 12px |
| 12 | Код ТН ВЭД в карточке товара | `.tnved-picker-list` (`TnvedPicker`) | `src/features/directories/products/TnvedPicker.css:19-34` | absolute top 40px | по полю, max-h 280px | 4px | 12px | **5** | 8px 8px |
| 13 | НКТ: ОКТРУ и меню действий | `.nct-picker-pop` + `.nct-picker-menu` (`OktruPicker`, `ActionMenu`) | `src/features/nct/nct.css:113-116` | fixed + обработчики (`ActionMenu.tsx:22-25`, `OktruPicker.tsx:30-33`) | min 240px (`:92`), wide 320px (`:95`) | 4px | 12px | 40 | min-height 34px, 6px 10px, **r 6px** |
| 14 | НКТ: поиск ОКТРУ | `.nct-oktru-search` (role="dialog") | `nct.css:126` | рядом с #13 | 400px | 4px | 12px | 40 | 6px 10px, r 6px |
| 15 | НКТ: единицы | `.nct-unit-menu` (`SettingsDrawer`) | `nct.css:232` | absolute | по полю, max-h 280px | 4px | 12px | 40 | min-height 34px, 6px 10px, r 6px |
| 16 | Подбор цен | `.budget-settings` (`BudgetTool`, role="dialog") | `src/features/goods/components/BudgetTool/BudgetTool.css:23` | состояние + обработчики (`BudgetTool.tsx:92-93`) | 330px | 16px | 12px | 40 | — |
| 17 | Клиент сметы | `.estimate-bar-fields` | `GoodsCalculator.css:12` | `<details>` (`GoodsEstimatesPage.tsx:136`) | min(640px, calc(100vw - 48px)) | **12px** | **8px** | 40 | — |
| 18 | Команды «/» в чате | `.rc-commands` | `ReferenceChat.css:162` | состояние | max 520px | 6px | 12px | **2** | 8px 12px |
| 19 | Итог результата | `.rs-sum-tip` | `src/features/goods/components/ResultStep/ResultSummary.css:21-22` | CSS hover/focus-within | min 320px | 12px 16px | 12px | 40 | — |
| — | Системный select | `::picker(select)` | `src/shared/styles/base.css:144-154` | платформа | max-h min(360px, 60vh) | 4px | 12px | — | min-height 34px, 6px 12px, **r 6px** (`:155`) |

Итого: **19** своих стилей выпадашек. Радиус контейнера: 12px — 16, 8px — 3 (`.ag-menu-list`, `.dump-menu`, `.estimate-bar-fields`). Внутренний отступ: 4px — 7, 6px — 7, 12px — 2, 16px — 2, 12px 16px — 1. z-index: 40 — 10, 70 — 3, 5 — 2, 2 — 3, 6 — 1. Радиус пункта: 8px, кроме НКТ и системного select (6px — 5 правил). Высота пункта: 32px, 34px, 38px, 40px или по отступам. Тень у всех одна — `--tf-shadow-pop`. Обработчик «щелчок мимо + Esc» написан заново в 13 файлах: `AgentPanel`, `BudgetTool`, `EstimatesSidebar`, `ColumnFieldMenu`, `ImportStep`, `AntiDumpingChooser`, `ResultMenu`, `ReviewStep`, `ParamChips`, `ActionMenu`, `OktruPicker`, `AppHeader`, `RatesConverter`. Общий хук `useEscape` (`src/shared/hooks/useEscape.ts`) используют только `Modal`, `Drawer`, `PhotoLightbox`.

---

### 6.2 Карточки и плитки действий

Общего компонента карточки нет. Почти все карточки повторяют одну тройку: `border: 1px solid var(--tf-border); border-radius: var(--tf-radius-card); background: var(--tf-card)`. Различаются внутренним отступом.

| Отступ | Классы (файл:строка) | Кол-во |
|---|---|---|
| 0 (обёртка таблицы/листа) | `.dir-table-wrap` `list-page.css:52`; `.alog-card` `agentLog.css:20`; `.dc-card` `decisions.css:10`; `.nom-card` `nomenclature.css:93`; `.pd-card` `productDirectory.css:7`; `.nct-card` `nct.css:34`; `.rs-card` `ResultStep.css:59`; `.rv-card` `goods.css:21` (radius **8px**, перебит на 12px в `ReviewStep.css:93`); `.uf-sheet` `utilFee.css:36`; `.uf-rows` `utilFee.css:191`; `.ec-table-wrap` `ExportCheckPage.css:108`; `.ec-summary` `:45`; `.cer-sheet-card` `ceramics.css:57`; `.rs-problems` `CalculationErrors.css:2`; `.tr-segments` `translator.css:23`; `.du-list` `DataUpdatesPage.css:4`; `.rc` `ReferenceChat.css:3`; `.pe-card` `ProductEntryPanel.css:10`; `.uf-calc` `utilFee.css:104` | 19 |
| 8px 12px | `.alog-stat` `agentLog.css:9`; `.rc-base` `ReferenceChat.css:85`; `.rc-names` `:136`; `.rc-game` `:210` | 4 |
| 8px 16px | `.sir-bar` `SirControls.css:2`; `.home-notice` `HomePage.css:66` (жёлтая); `.home-action` `HomePage.css:33` | 3 |
| 12px 16px | `.alog-column` `agentLog.css:73` (фон `--tf-bg`); `.cer-editor` `ceramics.css:116`; `.dir-transfer-panel` `DirectoryTransfer.css:6`; `.dump-panel` `nomenclature.css:44`; `.dbase-readiness` `documentsBase.css:100`; `.dbase-alert` `:139` (жёлтая); `.ag-card/.ag-item/.ag-section/.ag-result` `agent.css:58`; `.dl` `documents.css:4`; `.rs-itp-pop` `ResultSummary.css:57`; `.nct-setup` `nct.css:183`; `.rc-cand` `ReferenceChat.css:110` (фон `--tf-bg`) | 11 |
| 14px 16px | `.du-docsource` `DataUpdatesPage.css:56` | 1 |
| 16px | `.cer-card` `ceramics.css:23`; `.rc-answer` `ReferenceChat.css:108`; `.ag-proposal` `agent.css:165` (рамка **1.5px** `--tf-green`) | 3 |
| 16px 20px / 12px 20px | `.uf-verdict` `utilFee.css:130`; `.uf-possible` `utilFee.css:148` (жёлтая) | 2 |
| 32px 36px 28px | `.es-empty-card` `GoodsEstimatesPage.css:13` | 1 |
| 32px + тень | `.login-card` `auth.css:3-10` (единственная карточка с `--tf-shadow-1`) | 1 |

Итого **9** вариантов отступа у одной и той же карточки; фон: `--tf-card` и `--tf-bg` (у `.alog-column`, `.rc-cand`, панели `.ag-panel`).

#### Плитки действий на главной

| Элемент | Файл:строка | Значения |
|---|---|---|
| `.home-action` (4 плитки: `HomePage.tsx:81,84,87,90`) | `src/features/home/HomePage.css:33-52` | grid 30px + 1fr; min-height 48px; padding 8px 16px; border 1px `--tf-border`; radius 12px; bg card; hover border `--tf-muted` |
| Иконка | `HomePage.css:54` | 30×30px, radius 8px, bg `--tf-green-soft` |
| Основная (`.primary`) | `HomePage.css:58-62` | bg/border `--tf-green`, текст #fff, иконка rgba(255,255,255,.14) |
| Пояснение | `HomePage.css:56` | `.home-action-text { display: none }` — описание есть только в атрибуте `title` |

---

### 6.3 Таблицы

| # | Реализация | Файл:строка | Шапка (высота / отступ / шрифт / фон) | Ячейка (высота / отступ) | Где |
|---|---|---|---|---|---|
| 1 | `.dir-table` (общая для страниц-списков) | `src/shared/styles/list-page.css:54-69` | 34px / 6px 12px / 12px 600 / `--xl-head` | 36px / 4px 12px | 23 таблицы |
| 1a | ↳ `.alog-table` | `agentLog.css:36-37` | — | **50px / 8px 12px**; min-width 1180px | AgentLog, UserActions |
| 1b | ↳ `.dbase-table` | `documentsBase.css:16-17` | — | **48px / 8px 12px**; min-width 960px | DocumentsBase ×5, LegalActs ×3, LocalActs ×2 |
| 1c | ↳ `.nct-table` | `nct.css:47-50` | padding-inline **15px** | **56px / 6px 8px** | NctBatchPage |
| 1d | ↳ `.dc-table` | `decisions.css:23-24` | 34px / **4px 12px** | — ; min-width 900px | Decisions |
| 2 | `table.sheet` (сетка Excel, накладывается сверху) | `src/shared/styles/sheet.css:7-10`; номера строк `.sheet-rownum` `:12-32` (колонка 38px) | `--xl-head` | границы 1px `--xl-grid` | 30 из 32 HTML-таблиц |
| 3 | `.dump-table` | `nomenclature.css:53-55` | **auto / 8px 12px** | **auto / 8px 12px**, vertical-align top; border-collapse: collapse | AntiDumpingPanel |
| 4 | `.sir-profiles` | `RiskIndicatorsPanel.css:4-6` | **6px 8px** | **8px** | RiskIndicatorsPanel, DataUpdates |
| 5 | `.uf-table` | `utilFee.css:50-53` | 34px / 4px 12px / z-index 2 | 36px / 4px 12px — повтор значений `.dir-table` | UtilFee ×2 |
| 6 | `.ec-table` (без `.sheet`) | `ExportCheckPage.css:101-104` | auto / 6px 12px / **13px**, цвет `--tf-text-2` | auto / **5px 12px** | ExportCheck |
| 7 | `.sc-totals` / `.sc-rows` | `SirCompareModal.css:22-24`, `:44-48` | **8px 16px** / 8px 12px; фон шапки **`--tf-bg`** | 8px 16px / 8px 12px; обёртка radius **2px** (`:44`) | SirCompareModal |
| 8 | `.rs-table` (без `.sheet`, сетка своя) | `ResultStep.css:74-76` | 34px / 4px 12px !important / z-index 3 | 36px / 4px 12px !important | ResultTable |
| 9 | `.goods-page table` (старый общий стиль сметы) | `src/features/goods/calculator/calculatorPage.css:23-63` | 4px 4px / **11px** / z-index 1 | **2px 4px**, 11px; чётные строки `--xl-hover`, наведение `--tf-ok-bg` | перебивается `.rs-table` через `!important` |
| 10 | Jspreadsheet: лист проверки `.xs-host` | `ReviewSheet.css:14-15`, `:23` | 34px / 0 10px | 36px (компактно 32px) / **0 10px**; thead z-index 6 | ReviewSheet |
| 11 | Jspreadsheet: предпросмотр файла `.xp-host` | `ExcelPreview.css:13-18` | 34px / 0 10px / z-index 3 | 36px / 0 10px | ExcelPreview |
| 12 | Псевдотаблица на CSS grid `.dp-table-head` / `.dp-item` | `DirectoryPickerModal.css:32-50` | колонки 132px / 1fr / 120px / 56px | min-height 48px, 8px 12px, radius 8px | DirectoryPickerModal |
| 13 | Псевдотаблица `.tr-seg` | `translator.css:24-26` | колонки 48px / 1fr / 1fr | 8px 12px | TranslatorDocumentPage |

Итого: **13** реализаций таблиц. Отступы ячеек: 4px 12px, 8px 12px, 6px 8px, 5px 12px, 0 10px, 8px 16px, 8px, 2px 4px — **8 вариантов**. Высота строки: 32 / 36 / 48 / 50 / 56px. Фон шапки: `--xl-head` (#eff2ee) везде, кроме `.sc-rows` (`--tf-bg` #f6f7f5). Рамка выделения Jspreadsheet: `sheet.css:43-47`.

---

### 6.4 Модальные окна и боковые панели

#### Модальные окна

| Реализация | Файл:строка | Фон-затемнение | z-index | Карточка | Ширина | Шапка / тело / низ |
|---|---|---|---|---|---|---|
| **`Modal` (общий)** | `src/shared/components/Modal/Modal.tsx`, `src/shared/styles/modal.css:2-11` | `--tf-overlay` rgba(20,30,24,.35); padding 16px | 70 | radius 12px (≤768px: 8px); shadow-modal; max-height min(88vh, 800px) | prop `width`, по умолчанию 560px | 16px 20px 12px / 16px 20px / 12px 20px |
| ↳ `DirectoryPickerModal` | `DirectoryPickerModal.tsx:100`; `DirectoryPickerModal.css:6-8` | — | — | max-height min(88vh, **860px**) | **880px** | тело 12px 0 0 |
| ↳ `SirCompareModal` | `SirCompareModal.tsx:90` (через `createPortal`); `SirCompareModal.css:6-8` | — | — | max-height **94vh** | **1240px** | тело 16px 24px 20px |
| ↳ `ShareDialog` | `src/features/home/ReferenceChat/ShareDialog.tsx:70` | — | — | — | **440px** | — |
| **`RowPhotos` (своё окно)** | `src/features/goods/components/RowPhotos/RowPhotos.tsx:80`; `RowPhotos.css:5,8` | **rgba(12,22,16,.72)**; padding 24px | 70 | radius 12px; shadow-modal; min(1120px, 96vw) × min(700px, 90vh) | — | свои Esc и стрелки (`RowPhotos.tsx:55-63`), без `useDialogFocus` |
| **`PhotoLightbox` (общий, но своя рамка)** | `src/shared/components/PhotoLightbox/PhotoLightbox.tsx:35`; `PhotoLightbox.css:43-65` | **rgba(13,25,18,.72)**; padding 24px | **71** (calc(var(--z-overlay) + 1)) | radius **8px**; shadow-modal; padding 16px (галерея 28px 56px 40px) | max min(92vw, 900px) | своя кнопка закрытия |

Итого: общий `Modal` используется **3** раза; своих окон — **1** (`RowPhotos`) плюс `PhotoLightbox` со своей рамкой. Цвет затемнения — **3** разных; радиус карточки — 12px и 8px.

Поповеры с role="dialog" (по виду меню, по разметке диалог): `.dump-menu` (`AntiDumpingChooser.tsx:99`), `.budget-settings` (`BudgetTool.tsx:109`), `.es-panel` (`EstimatesSidebar.tsx:92`), `.nct-oktru-search` (`OktruPicker.tsx:112`) — **4**.

#### Боковые панели

| Реализация | Файл:строка | Значения |
|---|---|---|
| **`Drawer` (общий)** | `src/shared/components/Drawer/Drawer.tsx`; `src/shared/styles/drawer.css:6-16,21,26,73` | затемнение `--tf-overlay`, z 70; width min(560px, 100%); тень **shadow-pop** (у `Modal` — shadow-modal); шапка 16px 20px 12px; тело 4px 20px 20px; низ 12px 20px |
| ↳ ширины | `agentLog.css:60` `.alog-entry` min(**1240px**, 100%); `documentsBase.css:61` `.dbase-entry` min(**980px**, 100%); `decisions.css:69` `.dc-drawer` min(**600px**, 100%); `employees.css:35` `.emp-estimates` min(**520px**, 100%) | 5 ширин: 520 / 560 / 600 / 980 / 1240px |
| ↳ где используется (15) | `AgentLogEntry.tsx:44`, `DecisionDrawer.tsx:105`, `DecisionImport.tsx:164`, `DecisionManual.tsx:60`, `DirectoryPanel.tsx:39`, `DocumentsBasePage.tsx:166`, `DocumentsBasePage.tsx:285`, `LegalActsUpdates.tsx:160`, `LocalActs.tsx:71`, `EmployeeEstimatesPanel.tsx:23`, `EmployeesPage.tsx:117`, `SettingsDrawer.tsx:50`, `HistoryDrawer.tsx:35`, `UploadDrawer.tsx:72`, `HintsPanel.tsx:56` | `DecisionDrawer`, `SettingsDrawer`, `UploadDrawer` — на общем `Drawer` |
| **`RowPanel` `.rp` (своя)** | `RowPanel.tsx:72`; `ResultStep.css:137`, `:167-168` | ≥1440px — sticky-колонка, radius 12px; <1440px — fixed справа, z 70, width min(clamp(360px, 28vw, 440px), 100vw), radius 0, тень **`-12px 0 32px rgba(23,32,27,.16)`** (не токен), затемнение `.rs-backdrop` `--tf-overlay`; **закрытия по Esc нет, фокус не удерживается, нет aria-modal** |
| **`AgentPanel` `.ag-panel` (своя, без затемнения)** | `agent.css:7-22` | fixed, right 16px; z-index **calc(var(--z-dropdown) + 5) = 45**; width min(var(--ag-width, 440px), calc(100% - 32px)); radius 12px; bg **`--tf-bg`**; shadow-pop; свой Esc (`AgentPanel.tsx:150-160`) |
| **`EstimatesSidebar` `.es-panel` (своя)** | `EstimatesSidebar.css:22`, `:71` | 320px; shadow-pop; на узком экране fixed без затемнения |
| **`.rc-history` на узком экране** | `ReferenceChat.css:198` | absolute, z-index 6, radius 12px, shadow-pop |

Итого: общий `Drawer` — **15** использований; своих боковых панелей — **4**.

Есть ещё отдельный шаблон «встроенной раскрывающейся панели» (кнопка `.secondary.active` открывает карточку над таблицей, а не `Drawer`): `CodeCheck`, `AntiDumpingPanel` (`.dump-panel`), `RiskIndicatorsPanel` на номенклатуре (`NomenclaturePage.tsx:69-78`); `BaseImport` / `ProductForm` (`.cer-editor`) в керамике; `DirectoryTransfer` (`.dir-transfer-panel`); `ItpCalculator` (`.rs-itp-pop`).

---

### 6.5 Уведомления и тосты

#### Плавающие сообщения (position: fixed)

| Реализация | Файл:строка | Положение | Вид | Где |
|---|---|---|---|---|
| **`.banner` (общий класс)** | `src/shared/styles/app-shell.css:18-47` | top **64px**, right **16px**; z 100 | max-width 420px; padding 8px 12px; radius 8px; border; ошибка `--tf-error-bg`, `.ok` `--tf-ok-bg`; shadow-pop; кнопка × | 22 вхождения в 16 файлах (в том числе внутри `Drawer`: `HintsPanel`, `LocalActs`, `LegalActsUpdates`, `DocumentsBasePage`, `AgentLogEntry`) |
| `.tr-toast` | `src/features/translator/translator.css:88-90` | **bottom 20px, right 20px**; z 100 | padding 8px **16px**; bg `--tf-green-hover`, текст #fff; fs-sm; `.error` bg `--tf-error` | `TranslatorDocumentPage.tsx:349` |
| `.nct-toast` | `src/features/nct/nct.css:28-30` | bottom 20px, right 20px; z 100 | копия `.tr-toast` + иконка; анимация `nct-toast-in` совпадает с `tr-toast-in` | `NctBatchPage.tsx:203` |
| `.code-notice` | `GoodsCalculator.css:47-53` | **bottom 24px, по центру**; z 100 | padding 8px 8px 8px 16px; bg **`--tf-text`** (тёмный); `.failed` белый с красной рамкой; кнопка «Отменить»; сам скрывается через 8000 ms (`CodeNotice.tsx:14`) | GoodsCalculator |

Итого: **4** реализации тоста, 3 разных положения (сверху справа / снизу справа / снизу по центру), 3 фона.

#### Сообщения внутри страницы

| Класс | Файл:строка | Значения | Использование |
|---|---|---|---|
| `.dir-transfer-error` / `.dir-transfer-ok` | `DirectoryTransfer.css:21-22` | padding 8px 12px; radius 8px; fs-sm; ошибка 600 | 25 вхождений, в том числе вне `DirectoryTransfer`: Translator, Trademarks, Nomenclature, DataUpdates, Decisions, KzList, RiskIndicators, AntiDumping, CodeCheck |
| `.nct-banner` (.warn/.error/.ok) | `nct.css:19-22` | padding 8px 12px; radius 8px; **border 1px**; fs-sm | NCT (5 мест) |
| `.dc-error` | `decisions.css:59` | margin 0 0 8px; padding 8px 12px; fs-sm 600 | Decisions (5) |
| `.ag-error` / `.ag-notice` | `agent.css:156-157` | padding 8px 12px; fs-md | AgentPanel |
| `.rc-error` / `.rc-notice` | `ReferenceChat.css:153-154` | ошибка 8px 12px fs-md 600; заметка **6px 12px** | ReferenceChat, ShareDialog |
| `.sc-error` | `SirCompareModal.css:15` | 8px 12px, fs-md, **400** | SirCompareModal |
| `.xp-error` | `ExcelPreview.css:37` | margin 12px; padding **8px 10px**; fs-md 600 | ExcelPreview |
| `.home-state.error` | `HomePage.css:104` | 16px; radius **12px**; border | HomePage |
| только текст: `.error` | `base.css:178` | fs-md | Login, Register, ceramics (4) |
| только текст: `.drawer-error`, `.emp-estimates-error`, `.rc-name-error`, `.rp-field-error`, `.dc-field-error` | `drawer.css:76`, `employees.css:44`, `ReferenceChat.css:143`, `ResultStep.css:180`, `decisions.css:127` | — | — |
| предупреждения | `.tr-warning` `translator.css:20` (border, fs-sm); `.budget-warning` `BudgetTool.css:39` (6px 12px, fs-md); `.rv-undo` `ReviewStep.css:129` (6px 16px, линия снизу); `.im-source-missing` `ImportStep.css:36`; `.home-notice` `HomePage.css:66` (radius 12px); `.dbase-alert` `documentsBase.css:139` (12px 16px, radius 12px); `.rc-shared-banner` `ReferenceChat.css:245` (info); `.ec-status-line` `ExportCheckPage.css:38`; `.ec-verdict` `:50-57`; `.uf-verdict` / `.uf-possible` `utilFee.css:130,148` | — | — |

Итого ошибок: **8** стилей в рамке + **6** текстовых. Одна и та же ошибка загрузки списка показывается тремя способами: плавающий `.banner` (Employees, ProductDirectory, AgentLog, UserActions, DocumentsBase, ExportCheck, UtilFee, Ceramics), строка `.dir-transfer-error` в потоке (Decisions, Nomenclature, Trademarks, Translator), `.nct-banner` (NCT).

#### Подтверждения

`window.confirm` — **31** вызов в 18 файлах, `window.alert` — 0, своего окна подтверждения нет: `BaseTab.tsx:66`, `DecisionDrawer.tsx:97`, `DecisionImport.tsx:128`, `DirectoryPanel.tsx:20`, `ProductDirectoryPage.tsx:56`, `RiskIndicatorsPanel.tsx:101`, `EmployeesPage.tsx:91,98`, `useAgentBatch.ts:18`, `GoodsCalculator.tsx:375`, `ResultStep.tsx:306,315,326,350`, `ReviewStep.tsx:228`, `GoodsEstimatesPage.tsx:96`, `useExcelImport.ts:81,94,100`, `ReferenceChat.tsx:305`, `NctBatchPage.tsx:103,129,139,160`, `TranslatorDocumentPage.tsx:170,195,220`, `UtilFeeRows.tsx:112`, `HintsPanel.tsx:27,31,37`. Встроенное подтверждение без `confirm` — только `.rp-confirm` в `RowPhotos.css:63`.

---

### 6.6 Подсказки

| Способ | Где | Кол-во |
|---|---|---|
| Атрибут `title` | все функции | **350** в 94 файлах |
| Своя подсказка `.rs-sum-tip` (role="tooltip", показывается при наведении/фокусе) | `ResultSummary.tsx:65`; `ResultSummary.css:21-27`: min-width 320px, padding 12px 16px, radius 12px, shadow-pop, z 40 | 1 |
| Раскрытие при наведении `.rc-nav` | `ReferenceChat.css:51` | 1 |
| Подсказки Jspreadsheet `.jtooltip` | только шрифт, `base.css:100` | — |

Важная информация только в `title`: описания плиток главной (`HomePage.tsx:81-90`, текст в разметке скрыт `display: none`, `HomePage.css:56`), пояснения пунктов меню шапки (`AppHeader.tsx:18-35`, `:80`).

---

### 6.7 Вкладки

| # | Реализация | Файл:строка | Значения | Использований |
|---|---|---|---|---|
| 1 | `.dir-seg` (общий класс) | `src/shared/styles/list-page.css:44-47` | контейнер padding 2px, border 1px, radius 8px, bg `--tf-chip`; кнопка 26px, 0 12px, radius 8px, fs-md 500; активная bg card, 600, shadow-1; ≤560px — на всю ширину (`:123-124`) | **24** |
| 2 | `.cer-tabs a` (копия `.dir-seg button` для ссылок) | `src/features/ceramics/ceramics.css:15-20` | 26px, 0 12px, radius 8px; активная shadow-1; счётчик `.dir-count` | 1 (`CeramicsPage.tsx:35`) |
| 3 | `.est-steps` (этапы-вкладки сметы) | `GoodsCalculator.css:18-38` | см. 6.1 | 1 (`CalculatorStepper.tsx:30`) |

ARIA у `.dir-seg` для одной и той же задачи разная: `role="tablist"` — 8 (`ExportCheckPage.tsx:204`, `LocalActs.tsx:82`, `DocumentsBasePage.tsx:77`, `UtilFeePage.tsx:101`, `MatchTab.tsx:222`, `DirectoryPickerModal.tsx:102`, `ResultStep.tsx:400`, `ReviewStep.tsx:357`); `role="radiogroup"` — 14 (`DecisionsPage.tsx:110`, `DirectoryToolbar.tsx:19`, `StatusToggle.tsx:6`, `BudgetTool.tsx:113,129`, `ImportStep.tsx:139`, `SirCompareModal.tsx:124`, `SirControls.tsx:28,34,80`, `ParamChips.tsx:158`, `ReviewStep.tsx:322`, `NctBatchPage.tsx:212`, `TranslatorDocumentPage.tsx:290`); без роли с `aria-pressed` — 1 (`AgentLogPage.tsx:119`); `<nav>` — 1 (`CeramicsPage.tsx:35`). Фильтр строк по статусу — `tablist` в ResultStep, ReviewStep, ExportCheck, MatchTab и `radiogroup` в Decisions, DirectoryToolbar, Translator, NCT.

Локальные переопределения `.dir-seg`: `.dc-tabs` `decisions.css:16-17`; `.ec-tab` `ExportCheckPage.css:94-96` (счётчик rgba(0,0,0,.06)); `.nct-tabs` `nct.css:38-40`; `.uf-tabs` `utilFee.css:188`; `.budget-gap-seg` `BudgetTool.css:27-28` (96px, grid 1fr 1fr); `.rv-menu .dir-seg` `ReviewStep.css:126`; `.sc-options` — активная bg `--tf-warn-text` (`SirCompareModal.css:11`); `.drawer-status` `drawer.css:67-70`.

---

### 6.8 Пагинация

| Схема | Где | Файл:строка | Вид |
|---|---|---|---|
| «Показать ещё N» (дозагрузка) | Номенклатура | `NomenclaturePage.tsx:123-125`; `.nom-more` `nomenclature.css:16` (padding 16px), перебито на 8px в `:97` | `.secondary` + «Загрузка…» |
| | База решений | `DecisionsPage.tsx:147`; `.dc-more` `decisions.css:19` (padding 8px) | «Показано X из Y» + `.secondary` |
| | Керамика, база | `BaseTab.tsx:125-127`; `.cer-sheet-foot` `ceramics.css:61` (padding 8px) | `.secondary` |
| | ТРОИС | `TrademarksPage.tsx:83`; `.tm-more` `TrademarksPage.css:10` (margin 8px 12px) | **`.button-link`** (ссылка, не кнопка) |
| Страницы «← Новее / Старее →» | Журнал агента | `AgentLogPage.tsx:103-106`; `.alog-more` `agentLog.css:56` (padding 8px 12px) | 2 × `.secondary` + диапазон |
| | Журнал действий | `UserActionsPage.tsx:102-105`; тот же `.alog-more` | то же |

Итого: **2** схемы, 6 мест, **5** классов подвала. Нумерованных страниц нет. Без пагинации, с ограничением показа — `LocalActs.tsx:90` («Показаны …»), `.dp-more` `DirectoryPickerModal.css:61`.

---

### 6.9 Пустые экраны

| Класс | Файл:строка | Значения | Тексты (примеры) |
|---|---|---|---|
| `.dir-empty` (ячейка таблицы) | `list-page.css:112` | padding 48px 20px !important; `--tf-muted`; center | «Подборов за период нет. Расширьте период или снимите фильтры.» (`AgentLogPage.tsx:97`); «Ничего не найдено.» (`BaseTab.tsx:108`); «Ничего не найдено» (`DecisionsPage.tsx:124`, `NctBatchPage.tsx:251`, `TranslatorPage.tsx:52`, `TranslatorDocumentPage.tsx:299`); «Ничего не найдено. Измените поиск или фильтр.» (`ProductDirectoryPage.tsx:89`); «Сотрудников пока нет.» (`EmployeesPage.tsx:133`); «Партий пока нет.» (`NctPage.tsx:57`); «Действий за период нет.» (`UserActionsPage.tsx:84`); «Нет строк с таким статусом.» (`ResultsTable.tsx:60`) |
| `.dir-empty.es-note` | `EstimatesSidebar.tsx:57-59` | то же + margin 0 | «Смет пока нет. Создайте первую.» / «Ничего не найдено.» |
| `.dir-empty.ec-empty` | `ExportCheckPage.tsx:212`; `ExportCheckPage.css:98` | + border 1px **dashed**, radius 12px | «Нет строк в этом списке.» |
| `.dbase-empty` | `documentsBase.css:38` | padding **16px 12px**; fs-md; center | «Ответов «Документы для ввоза» не найдено.» (`DocumentsBasePage.tsx:118`), «Актов в кэше не найдено.» (`:141`) |
| `.dbase-muted` | `documentsBase.css` | текст | «Новых редакций нет.» (`LegalActsUpdates.tsx:56`) |
| `.sir-empty` | `RiskIndicatorsPanel.css:3` | margin 0 0 8px; `--tf-text-2` | «Профили ещё не загружены администратором.»; используется и в `TrademarksPage.tsx:58` (CSS чужой функции подключён в `TrademarksPage.tsx:12`) |
| `.dump-empty` | `nomenclature.css:51` | fs-sm | «Мер нет.» |
| `.emp-estimates-empty` | `employees.css:43` | margin 16px 0 0 | «У сотрудника пока нет смет.» |
| `.hints-empty` | `AppHeader.css:115` | margin 12px 0 0 | «Подсказок пока нет. …» |
| `.home-state` | `HomePage.css:102` | padding 16px; border 1px **dashed**; radius 12px | «Смет пока нет. Нажмите «Новая смета» — она появится здесь.» (`HomePage.tsx:111`) |
| `.es-empty-card` (большой пустой экран) | `GoodsEstimatesPage.css:12-26` | 560px; padding 32px 36px 28px; иконка 32px; h1 20px; 3 шага; кнопка | «Начните с новой сметы» (`GoodsEstimatesPage.tsx:142`) |
| `.rc-empty` | `ReferenceChat.css:70-73` | max 520px; иконка 60×60, radius 12px; h3 16px | «Какой код у товара?» (`ReferenceChat.tsx:357`) |
| `.ag-empty` | `agent.css:93-94` | grid, gap 8px | «Нет наименования и фото — агенту не по чему искать. …» (`AgentPanel.tsx:374`) |
| Пустые в списках-поповерах | `.cer-combo-empty` `ceramics.css:182` (12px, fs-sm); `.tnved-picker-empty` `TnvedPicker.css:41`; `.dump-menu-empty` `AntiDumpingChooser.css:21` (fs-xs); `.rc-share-empty` `ReferenceChat.css:241`; `.cur-empty` `AppHeader.css:170`; `.dp-empty` `DirectoryPickerModal.css:59`; `.nct-oktru-status` `nct.css` (10px) | разные отступы и шрифты 11/12/13px | «Ничего не найдено», «Нет такой валюты», «Никого не нашлось» |
| Прочие текстовые | `.rc-history-empty` `ReferenceChat.css:18`; `.ag-empty-line` `agent.css:125`; `.dl-empty` `documents.css:48`; `.tr-seg-empty` `translator.css:34` (курсив); `.rv-empty-filter` `ReviewStep.css:131` | — | — |

Итого: **≈20** классов пустого состояния. Текст «Ничего не найдено» пишется в 3 вариантах: без точки, с точкой, с дополнением «Измените поиск или фильтр.».

---

### 6.10 Загрузчики, скелетоны, прогресс

| Вид | Реализация | Файл:строка | Значения | Где |
|---|---|---|---|---|
| Спиннер | `.goods-spinner` (единственный) | `src/features/goods/goods.css:24-25` | 16×16px; border 2px `--tf-border`, верх `--tf-green`; 0.8s | `AgentPanel.tsx:371`, `AgentSteps.tsx:63`, `DirectoryPickerModal.tsx:108` (3) |
| Скелетон | `.home-row.skeleton` (единственный) | `HomePage.css:100-101` | min-height 52px; переливание 1.2s | `HomePage.tsx:110` |
| «Печатает…» | `.ag-typing` (точки **5px**) / `.rc-typing` (точки **6px**) | `agent.css:151-155`; `ReferenceChat.css:148-152` | одинаковые keyframes `ag-dot` и `rc-dot` | 2 копии |
| Пульсация | `cer-pulse` 1s, opacity .3 / `xs-pulse` 1.2s, .35 / `nct-pulse` 1.4s, .45 | `ceramics.css:72-73`; `ReviewSheet.css:105,112`; `nct.css:145-146` | — | 3 копии |
| Затемнение при перезагрузке | `.dir-table-wrap.dir-loading` opacity .6; `.dp-list.dp-loading` .6; `.sc-stale` .55 | `list-page.css:53`; `DirectoryPickerModal.css:37`; `SirCompareModal.css:19` | — | 3 |
| Полоса прогресса | `.alog-bar` | `agentLog.css:16-17` | height **4px**, radius **2px**, фон `--tf-border-inner` | AgentLog (role="progressbar", `AgentLogPage.tsx:139`) |
| | `.cer-progress-bar` | `ceramics.css:52-54` | 4px, radius 999px, фон `--tf-green-soft`, transform scaleX | MatchTab |
| | `<progress>` в `.dbase-readiness` | `documentsBase.css:111-114` | **6px**, radius 999px, фон `--tf-border` | DocumentsBase (`DocumentsBasePage.tsx:223`) |
| | `.nct-bar` | `nct.css:168-171` | 6px, сегменты, фон `--tf-border` | NctPage |
| | `.tr-progress` | `translator.css:10-11`, `:101-103` | 6px, radius 999px, фон `--tf-border-inner`, два слоя | Translator |
| Текст загрузки | «Загрузка…» — большинство; «Загружаем смету…» (`GoodsCalculator.tsx:389`, класс `.muted`); «Проверяем вход…» (`App.tsx:85`, `.centered`); «Ищем…» (`TnvedPicker.tsx:62`, `DirectoryPickerModal.tsx:123`); «Считаем оба варианта…» (`SirCompareModal.tsx:99`) | — | классы текста загрузки: `.dir-empty`, `.alog-loading` (`agentLog.css:33`, взят ещё в DocumentsBase и UserActions), `.dbase-empty`, `.dbase-muted`, `.hints-empty`, `.drawer-hint`, `.dump-empty`, `.sir-empty`, `.rc-share-empty`, `.es-note`, `.muted`, `.ag-wait`, `.sc-wait`, `.dc-head-meta`, `.centered` — **15** | — |

Итого: спиннер — 1, скелетон — 1, «печатает» — 2 копии, пульсация — 3 копии, полосы прогресса — **5** реализаций (высота 4/6px, 3 цвета фона дорожки).

---

## 7. Страницы

Маршруты: `src/shared/router/router.ts:42-90`, выбор страницы: `src/app/App.tsx:91-112`. Права (`src/shared/types/user.ts:13-21`): `isAdmin` — admin; `canTranslate` — admin и translator; `canEstimate` — все, кроме translator. Закрытые страницы проверяются в `App.tsx:39-40` (недоступный адрес перекидывает на главную, `App.tsx:67`) и ещё раз в `switch` (`App.tsx:97-101, 106, 109`). Неизвестный адрес → `/` (`router.ts:64`). На всех страницах после входа — `AppHeader` (+ `RatesConverter`, `HintsPanel` → `Drawer`).

| Путь | Страница | Кто видит | Каркас |
|---|---|---|---|
| `/` | `HomePage` | все | `.app-shell.home-shell`, своя шапка `.home-hero` (без `PageHead`) |
| `/estimates/goods`, `/estimates/goods/:id` | `GoodsEstimatesPage` | не translator | `.app-shell.goods-estimates-app`, без `PageHead` |
| `/directory/products` | `ProductDirectoryPage` | не translator | `.directory-page` + `PageHead` |
| `/directory/nomenclature` | `NomenclaturePage` | все | `.directory-page` + `PageHead` |
| `/directory/trademarks` | `TrademarksPage` | все | `.directory-page` + `PageHead` |
| `/decisions` | `DecisionsPage` | не translator | `.directory-page` + `PageHead` |
| `/employees` | `EmployeesPage` | admin | `.directory-page` + `PageHead` |
| `/agent-log` | `AgentLogPage` | admin | `.directory-page.alog` + `PageHead` |
| `/user-actions` | `UserActionsPage` | admin | `.directory-page.alog` + `PageHead` |
| `/documents-base` | `DocumentsBasePage` | admin | `.directory-page.alog.dbase` + `PageHead` |
| `/data-updates` | `DataUpdatesPage` | admin | `.directory-page` + `PageHead` |
| `/ceramics`, `/ceramics/base` | `CeramicsPage` (tab `match` / `base`) | не translator | `.directory-page` + `PageHead` |
| `/util-fee` | `UtilFeePage` | все | `.directory-page` + `PageHead` |
| `/export-check` | `ExportCheckPage` | все | `.directory-page` + `PageHead` |
| `/translator` | `TranslatorPage` | admin, translator | `.directory-page` + `PageHead` |
| `/translator/:id` | `TranslatorDocumentPage` | admin, translator | `.directory-page` + `PageHead` (back `.tr-back`) |
| `/nct` | `NctPage` | admin (в меню — группа «Инструменты», `AppHeader.tsx:28,41`) | `.directory-page` + `PageHead` |
| `/nct/:id` | `NctBatchPage` | admin | `.directory-page` + `PageHead` (back `.nct-crumb`) |
| `/login` | `LoginPage` | без входа | `.login-shell` + `.login-card` |
| `/register` | `RegisterPage` | без входа (на проде регистрация закрыта на сервере) | `.login-shell` + `.login-card` |

Итого 22 адреса, 20 страниц-компонентов; admin — 7 адресов, admin+translator — 2, не translator — 5 (с вариантами адресов), все — 5, без входа — 2.

### Компоненты по страницам

#### `/` — HomePage
- Общие: `AppHeader`, `Link`, `PhotoLightbox` (из чата), `CopyCode`, `LinkText`, `Modal` (через `ShareDialog`).
- Свои: `.home-action` ×4 (`HomePage.tsx:81-90`), `.home-notice` (только admin), список «Последние сметы» `.home-list/.home-row` + скелетон `.home-row.skeleton` + `.home-state`; `ReferenceChat` → `HistoryList`, `Thread` → `Answer`, `CopyAnswer`, `DocumentsAnswer` (из `features/goods/agent`), `RoadGame`, меню команд `.rc-commands`, карта `.rc-nav`.
- Окна: `ShareDialog` (`Modal` 440px), `PhotoLightbox`; подтверждение `window.confirm` (`ReferenceChat.tsx:305`).

#### `/estimates/goods[/:id]` — GoodsEstimatesPage (смета)
- Общие: `AppHeader`, `Link`, `DropZone`, `PhotoLightbox`, `CopyCode`, `CopyColumn`, `NumberField`, `LinkText`, `SearchIcon`.
- Каркас: `EstimatesSidebar` (полоса `.es-rail` + выезжающий `.es-panel`, или закреплённый 272px); пустой экран `.es-empty-card`; редактор клиента `.estimate-bar-editor` (`<details>`, `.estimate-bar-fields`); `GoodsCalculator` → `CalculatorStepper` (`.est-steps.compact`), `CodeNotice` (тост), `AgentPanel` (своя боковая панель), `DirectoryPickerModal` (`Modal` 880px), `RowPhotos` (своё окно), `PhotoLightbox`.
- **Шаг 1 `ImportStep`**: `DropZone`, `SourceSettings` (поповер `.rv-params-form.im-source-form` + `.dir-seg` листов), `ExcelPreview` (Jspreadsheet `.xp-host`) → `ColumnFieldMenu` (`.xp-menu`); плашка `.im-source-missing`.
- **Шаг 2 `ReviewStep`**: `ParamChips` (поповер `.rv-params-form`, `.rv-combo-list` стран, `NumberField`, `.dir-seg`), `ReviewSheet` (Jspreadsheet `.xs-host`), панель `.rv-panel` с вкладками `.dir-seg` (tablist), чипами `.rv-pchip`, меню `.rv-menu` (`<details>`), плотность `.dir-seg` (radiogroup), `.rv-undo`; окна: `RowPhotos`, `DirectoryPickerModal`, `AgentPanel`.
- **Шаг 3 `ResultStep`**: `ResultSummary` (`.rs-summary`, подсказка `.rs-sum-tip`, `CopyCode`), `SirControls` (`.sir-bar`, 3 × `.dir-seg`), `BudgetTool` (`BudgetRunButton`, `BudgetMeter`, поповер `.budget-settings`), `ResultMenu` (`.rs-menu`), `ItpCalculator` (`.rs-itp-pop`, `NumberField`), `CalculationErrors` (`.rs-problems`), вкладки `.dir-seg` (tablist), `ResultTable` (`.rs-table`, `CopyCode`, `CopyColumn`, `AntiDumpingChooser` → `.dump-menu`), `RowPanel` (своя боковая панель `.rp` + `.rs-backdrop`); окна: `SirCompareModal` (`Modal` 1240px), `DirectoryPickerModal`, `AgentPanel`, `CodeNotice`.
- `AgentPanel`: `ItemCard`, `BaseCard`, `AgentSteps` (`.goods-spinner`), `ResultCard` → `AgentEvidence`, `DeclarationsLink`, `DocumentsAnswer`, `CopyAnswer`; меню `.ag-menu-list` (`<details>`), `PhotoLightbox`.
- Подтверждения: 13 вызовов `window.confirm` (`GoodsEstimatesPage`, `GoodsCalculator`, `ResultStep` ×4, `ReviewStep`, `useExcelImport` ×3, `useAgentBatch`).

#### `/directory/products` — ProductDirectoryPage
- Общие: `AppHeader`, `PageHead`, `CopyCode`, `.dir-table`/`.sheet`, `.banner`.
- Свои: `DirectoryToolbar` (`.dir-search`, `.dir-seg` radiogroup), `RowActions`.
- Панель: `ProductEntryPanel` → `DirectoryPanel` (`Drawer`, onSubmit) → `TnvedPicker` (`.tnved-picker-list`), `StatusToggle` (`.dir-seg.drawer-status`), `SynonymFields`. `window.confirm` (архив, `:56`; закрытие без сохранения, `DirectoryPanel.tsx:20`).

#### `/directory/nomenclature` — NomenclaturePage
- Общие: `AppHeader`, `PageHead`, `CopyCode`, `SearchIcon`, `.dir-table`/`.sheet`.
- Свои встроенные панели (не `Drawer`): `CodeCheck` (через `useCodeCheck`), `AntiDumpingPanel` (`.dump-panel` + `.dump-table`), `RiskIndicatorsPanel` (через `useRiskIndicatorsPanel`, `.sir-profiles`); ошибка `.dir-transfer-error.nom-note`; «Показать ещё» `.nom-more`.

#### `/directory/trademarks` — TrademarksPage
- Общие: `AppHeader`, `PageHead`, `SearchIcon`, `.dir-table`/`.sheet`.
- Свои: `.tm-table`, «Показать ещё» `.button-link.tm-more`, пустой экран `.sir-empty` (чужой CSS), ошибка `.dir-transfer-error`.

#### `/decisions` — DecisionsPage
- Общие: `AppHeader`, `PageHead`, `CopyCode`, `CopyButton`, `SearchIcon`, `PhotoLightbox`, `.dir-table`/`.sheet`.
- Свои: `.dc-card`, `.dir-seg.dc-tabs` (radiogroup), «Показать ещё» `.dc-more`, сообщения `.dir-transfer-ok/-error`.
- Панели: `DecisionDrawer` (`Drawer` 600px, `DocumentsAnswer`, `PhotoLightbox`, `window.confirm`), `DecisionImport` (`Drawer`, `window.confirm`), `DecisionManual` (`Drawer`, onSubmit).

#### `/employees` — EmployeesPage (admin)
- Общие: `AppHeader`, `PageHead`, `Drawer` (новый сотрудник, `.emp-card`, onSubmit), `.banner` / `.banner.ok`.
- Панели: `EmployeeEstimatesPanel` (`Drawer` 520px). `window.confirm` ×2.

#### `/agent-log` — AgentLogPage (admin)
- Общие: `AppHeader`, `PageHead`, `.dir-table.alog-table`, `.banner`.
- Свои: `.alog-stat` карточки, `.alog-bar` (progressbar), `.dir-seg` без роли (`aria-pressed`), `.alog-loading`, пагинация `.alog-more`.
- Панель: `AgentLogEntryPanel` (`Drawer` 1240px) → `AgentEvidence`, `DocumentsAnswer`, `DeclarationsLink`, `StepsGroup`, `ResultCard`-части, `LinkText`, `PhotoLightbox`.

#### `/user-actions` — UserActionsPage (admin)
- Общие: `AppHeader`, `PageHead`, `.dir-table.alog-table`, `.banner`; CSS `agentLog.css`; пагинация `.alog-more`.

#### `/documents-base` — DocumentsBasePage (admin)
- Общие: `AppHeader`, `PageHead`, `SearchIcon`, `Drawer`, `.dir-table.dbase-table`, `.banner`; CSS `agentLog.css`.
- Свои: вкладки `.dir-seg` (tablist, 5: коды / акты / локальные / сравнение / изменения), `.dbase-readiness` с `<progress>`, `.dbase-alert`, `.dbase-help` (`<details>`), `LegalActsUpdates`, `LocalActsTable`.
- Панели: ответ по коду (`Drawer` 980px, `DocumentsAnswer`), сравнение (`Drawer` 980px), `LocalActPanel` (`Drawer` 980px, `.dir-seg` tablist), редакция акта (`Drawer` 980px).

#### `/data-updates` — DataUpdatesPage (admin)
- Общие: `AppHeader`, `PageHead`.
- Свои: `.du-list`, `.du-docsource`, свои `<input type="file">`, `useKzListUpload`, `useRiskIndicatorsUpload` (`.sir-profiles`), сообщения `.dir-transfer-ok/-error` (через `ok()` / `fail()`, `DataUpdatesPage.tsx:97-98`).

#### `/ceramics`, `/ceramics/base` — CeramicsPage
- Общие: `AppHeader`, `PageHead`, `DropZone`, `PhotoLightbox`, `SearchIcon`, `.banner`.
- Свои: вкладки-ссылки `.cer-tabs` (`<nav>`).
- `MatchTab`: `DropZone`, `SourceSettings` и `ExcelPreview` (+`ColumnFieldMenu`) из `features/goods`, `.cer-progress`, `.dir-seg.cer-filters` (tablist), `ResultsTable` → `ResultDetails` (`TypeCombo` → `.cer-combo-list`), `PhotoLightbox`.
- `BaseTab`: `TypeCombo`, встроенные панели `ProductForm` / `BaseImport` (`.cer-editor`), «Показать ещё» `.cer-sheet-foot`, `window.confirm`.

#### `/util-fee` — UtilFeePage
- Общие: `AppHeader`, `PageHead`, `CopyCode`, `CopyColumn`, `.banner`.
- Свои: `.dir-seg.uf-tabs` (tablist), `.uf-table`, `.uf-verdict`, `.uf-possible`, `UtilFeeRows` (`.uf-rows-table`, `window.confirm`).

#### `/export-check` — ExportCheckPage
- Общие: `AppHeader`, `PageHead`, `.banner`.
- Свои: свои поля файла (`ExportCheckPage.tsx:132,138`), `.ec-status-line`, `.ec-verdict`, `.ec-summary`, вкладки `.dir-seg.ec-tabs` (tablist), `.ec-table.ec-rows` (без `.sheet`), пустой `.dir-empty.ec-empty`.

#### `/translator` — TranslatorPage (admin, translator)
- Общие: `AppHeader`, `PageHead`, `SearchIcon`, `.dir-table.tr-table`, `.tr-progress`.
- Панель: `UploadDrawer` (`Drawer` + `DropZone compact`); ошибка `.dir-transfer-error`.

#### `/translator/:id` — TranslatorDocumentPage (admin, translator)
- Общие: `AppHeader`, `PageHead` (back `.secondary.tr-back`), `SearchIcon`.
- Свои: `.tr-doc-progress`, `.tr-warning`, `.dir-seg` (radiogroup), сегменты `.tr-seg`, `SegmentEditor`, `TaggedText`, тост `.tr-toast`, `window.confirm` ×3.
- Панель: `HistoryDrawer` (`Drawer`).

#### `/nct` — NctPage (admin)
- Общие: `AppHeader`, `PageHead`, `ChevronLeftIcon`, `.dir-table.nct-batches`, `.nct-progress`/`.nct-bar`.
- Свои: `InvoiceImport` (`DropZone`, `.nct-banner`).
- Панель: `SettingsDrawer` (`Drawer`, `.nct-unit-menu`, `.nct-banner`).

#### `/nct/:id` — NctBatchPage (admin)
- Общие: `AppHeader`, `PageHead` (back `.nct-crumb`), иконки `AlertIcon`, `CheckIcon`, `ChevronLeftIcon`, `DownloadIcon`, `ExternalIcon`, `SearchIcon`, `TrashIcon`.
- Свои: `.dir-seg.nct-tabs` (radiogroup), `.nct-table`, `OktruPicker` (`.nct-picker-pop` + `.nct-oktru-search`), `ActionMenu` (`.nct-picker-menu.nct-action-menu`), тост `.nct-toast`, `.nct-banner`, `window.confirm` ×4.

#### `/login`, `/register`
- Свои: `.login-shell`, `.login-card` (32px, shadow-1), `AuthRates`, `.auth-notice`, текстовая ошибка `.error`.

---

## 8. Итог

### 8.1. Расхождения по убыванию важности

Сначала идут дефекты, которые уже видны на экране. За ними — то, что сильнее всего мешает привести интерфейс к одному стандарту.

**A. Ошибки, видимые пользователю**

1. **Порядок подключения CSS ломает стили.** `src/main.tsx:3-4` импортирует `App` (а вместе с ним CSS всех страниц) раньше `base.css`, поэтому при равной специфичности побеждает `base.css`. Последствия:
   - `button:hover:not(:disabled)` (0,2,1) перекрашивает hover в `#174a30` у 8 элементов: `.xp-menu button`, `.dump-menu button` и его подвал, `.image-gallery-arrow`, `.image-lightbox-close`, `.rc-game-close`, `.rc-game-open`, `.nct-unit-menu button`, `.rc-attachment button`. У стрелок галереи текст `#1e5b3c` на фоне `#174a30` почти не виден.
   - У миниатюр-кнопок `.ag-photo`, `.dc-thumb`, `.rc-user-photos` на hover под фото проступает `#174a30`.
   - `.nct-menu-button` (nct.css:101): `.secondary` затирает `padding-right: 30px` и SVG-стрелку.
   - `.nct-confirm` (nct.css:144): `font-size: 11px` отменяется правилом `.button-link { font-size: inherit }` у 5 кнопок в NctBatchPage.
2. **Счётчики на неактивных вкладках не видны.** `.dir-count` (фон `#f1f3f0`) стоит на неактивной `.dir-seg` с тем же фоном `#f1f3f0`. Так в решениях, НКТ и на этапах 2–3 сметы; поправлено только в керамике.
3. **Старое правило `.goods-page table input/select`** (calculatorPage.css:23-84): 11px, radius 3px, padding 2px 4px, высота поля ≈18.65px. Оно задевает все поля и таблицы внутри сметы. Его перебивают через `!important`, а редактору jspreadsheet пришлось ставить `font: inherit`.
4. **Чекбокс «Логотипы без надписи»** (TrademarksPage.tsx:61) остался без стиля и получает от базового поля `width: 100%`, padding и рамку.
5. **Описания плиток на главной видны только в `title`:** текст в разметке скрыт (`display: none`, HomePage.css:56).

**B. Размеры: одинаковые по смыслу элементы разной высоты**

6. **Высоты кнопок — около 14 значений:** 16, ~19, 20, 22, 24, 26, 28, 30, 32, 33, 34, 36, 38, 42px. В базе заданы 32 и 28.
   - 30px: `.emp-count`, `.rv-params-edit`, `.copy-answer`, `.code-notice`, `.rc-steps`.
   - 33px: только GoodsEstimatesPage:136.
   - 34px: `.est-steps`, `.rc-send`, `.rc-attach`, `.ag-menu-list`.
   - 36px: `.app-header-hints`, `.cur-select-button`, `.nct-delete`, пункты меню.
7. **Основная `.sm` — 26px, вторичная `.sm` — 28px** (у основной нет рамки 1px). Комментарий в base.css:183 обещает 28px. Пары разной высоты стоят рядом в 4 местах: LegalActsUpdates:131/132, BaseCard:55/57, CalculationErrors:30/32, ImportStep:156. В DocumentsBasePage:309 кнопка переключается между `sm` и `secondary sm`, и высота прыгает 26↔28.
8. **Базовое поле — 35px** (6+21+6+2, line-height 1.5 × 14px), кнопка рядом — 32px. Всего высот полей 11: 18.65 / 26 / 28 / 30 / 32 / 34 / 35 / 36 / 36.2 / 37.5 / 38px. `.drawer-field` при `min-height: 36px` фактически 37.5px.
9. **Пункт меню сделан 8 раз:** высота 34 / мин. 32 / ≈32 / 36 / 36 / 36 / 36 / мин. 34px; radius 8 или 6px (НКТ); шрифт 13/500, 11px (`.dump-menu`), 13/400 (НКТ). Отступы `8px 12px`, в НКТ — `6px 10px`.
10. **Строки таблиц** — высота 32 / 36 / 48 / 50 / 56px. Отступы ячеек 8 видов: `4px 12px`, `8px 12px`, `6px 8px`, `5px 12px`, `0 10px`, `8px 16px`, `8px`, `2px 4px`. Таблиц 13 реализаций.
11. **Шрифт на кнопках — 7 размеров:** 11, 12, 13, 14, 16, 20, 24px. Токен `--fs-base: 14px` подписан «кнопки», а база берёт `--fs-md` 13px.
12. **Отправка в двух чатах:** `.rc-send` 34×34, `.ag-send` 32×32. Иконки тоже разные: 18px/viewBox 20/stroke 1.9 и 16px/viewBox 16/stroke 1.6.

**C. Общих компонентов нет, одно и то же сделано много раз**

13. **Выпадающее меню / поповер** — 19 отдельных стилей.
    - radius 12px у 16, 8px у 3: `.ag-menu-list`, `.dump-menu`, `.estimate-bar-fields`;
    - padding 4px ×7, 6px ×7, 12px ×2, 16px ×2;
    - z-index 40 / 70 / 5 / 2 / 6;
    - логика «клик мимо + Esc» написана в 13 файлах, а общий `useEscape` используют только Modal, Drawer, PhotoLightbox;
    - `.rs-menu` (310px) и `.rv-menu` (240px) — копии, отличаются только шириной.
14. **Сообщения об ошибке — 17 вариантов.**
    - `.banner.error` — тост, 19 мест;
    - `.nct-banner.error` — плашка 12px/500, 5 мест;
    - `.dir-transfer-error` — 12px/600, 20 мест;
    - `.ag-error` и `.rc-error` — 13px/600;
    - `.sc-error` — 13px/400;
    - `.dc-field-error` — 11px;
    - базовый `.error` — 7 мест.

    Ошибка загрузки на страницах-списках показывается тремя разными способами. `aria-invalid` стоит только у 4 полей.
15. **Тосты — 4 вида:** `.banner` сверху справа (64px / 16px); `.tr-toast` и `.nct-toast` снизу справа на 20px, почти копии друг друга; `.code-notice` снизу по центру на тёмном фоне.
16. **Подтверждения** — только `window.confirm`: 31 вызов в 18 файлах.
17. **Боковые панели:** общий `Drawer` используется 15 раз, у него 5 ширин (520 / 560 / 600 / 980 / 1240px). Своих панелей ещё 4: `RowPanel .rp`, `AgentPanel .ag-panel`, `EstimatesSidebar .es-panel`, `.rc-history`. У `RowPanel` тень вне токенов `-12px 0 32px rgba(23, 32, 27, .16)` (ResultStep.css:167), нет закрытия по Esc, удержания фокуса и `aria-modal`.
18. **Модальные окна:** общий `Modal` используется 3 раза (880 / 1240 / 440px). `RowPhotos` — своё окно, `PhotoLightbox` — своя рамка с radius 8px вместо 12px. Затемнение трёх цветов: `rgba(20, 30, 24, .35)` (токен), `rgba(12, 22, 16, .72)`, `rgba(13, 25, 18, .72)`. Тень у Drawer — `--tf-shadow-pop`, у Modal — `--tf-shadow-modal`.
19. **Кнопка выбора файла на `<label>`** — 8 реализаций. У `.cer-file-button` radius 0. Фокуса нет у 5: `cer-file-button`, `dc-file`, `dir-transfer-file`, `kz-file`, `du-file-link`. Состояние «занято» передаётся прозрачностью .45, .6 или .7.
20. **Зона загрузки — две:** `DropZone` (пунктир 1.5px `#8a918c`, radius 12px, высота 360/170px) и `.ec-drop` в сверке экспорта (пунктир 1.5px `#e3e6e2`, radius 8px, высота 66px).
21. **Остальное, что повторяется по месту:**
    - полоса прогресса — 5 реализаций (высота 4 или 6px, 3 цвета дорожки);
    - индикатор «печатает» — 2 копии (точки 5 и 6px);
    - пульсация — 3 копии (1s / 1.2s / 1.4s);
    - пустых состояний около 20 классов, «Ничего не найдено» в 3 формулировках, TrademarksPage берёт `.sir-empty` из CSS RiskIndicators;
    - пагинация — 2 схемы, 5 разных классов подвала: «Показать ещё» в ТРОИС сделано через `.button-link`, в остальных местах через `.secondary`;
    - ссылка «назад» — `.nct-crumb` 28px и `.secondary.tr-back` 32px.
22. **Вкладки `.dir-seg`** — 24 использования с разными ролями: `tablist` ×8, `radiogroup` ×14, без роли ×1, `nav` ×1. Один и тот же фильтр строк — `tablist` в ResultStep, ReviewStep, ExportCheck, MatchTab и `radiogroup` в Decisions, Translator, НКТ. Классы `.cer-tabs a` и `.est-steps` — отдельные копии.

**D. Иконки**

23. **«Закрыть» — около 11 вариантов.**
    - SVG: 7 вариантов, размеры 12 / 14 / 16px, размах креста 7 и 8, stroke 1.5 / 1.6 / 1.7 / 1.8;
    - символ `×` текстом в 30 кнопках (16px, в ExportCheckPage.css:36 — 20px) и `✕` в 4 местах;
    - подложки: круги 20 / 22 / 24 / 30px, квадраты 24 / 28 / 30 / 32px.

    Общий `CloseIcon` (icons.tsx:9) используют только Modal, Drawer и SettingsDrawer НКТ. В баннерах 13 из 14 крестиков без `aria-label`.
24. **Шеврон вниз** — 6 вариантов SVG: 12/vb12 ×4, 10/vb10 ×3, 9/vb10, 14/vb16 sw1.6, 16 sw1.7, плюс 6 data-URI и глиф `▾`. В `icons.tsx` шеврона вниз нет. На одной странице сметы «предыдущая/следующая строка» нарисованы двумя способами: AgentPanel.tsx:334/337 — 14px sw1.6, RowPanel.tsx:79/80 — 16px sw1.7.
25. **Галочка:** 7 разных SVG-контуров и глиф `✓` в 18 местах. Три разных компонента с именем `CheckIcon`: icons.tsx:10, HomePage.tsx:24, AgentSteps.tsx:63.
26. **ИИ/искра** — 4 варианта: залитая звезда (AgentPanel.tsx:378/386 и почти такая же в BudgetTool.tsx:70, координаты отличаются на 0.1–0.3), контурная (sheetCells.ts:126, sw 1.6) и глиф `✦` (RowPanel.tsx:40).
27. **Повторы других иконок:**
    - «Копировать» — 2 компонента с одинаковым контуром, но разной толщиной: icons.tsx:6 — 16px sw1.5 round; CopyIcon.tsx:5 — 12/13/14px sw1.4 butt;
    - «Лупа» — 2 варианта: r 4.5 sw 1.5 16px и r 4.2 sw 1.6 15px;
    - «Инфо» скопирована 5 раз без изменений;
    - «Ещё ⋯» — 3 копии (14 / 16 / 16px).
28. **Толщина линии** задана как 1.3 / 1.4 / 1.5 / 1.6 / 1.7 / 1.8 / 1.9 / 2. Сеток viewBox 6 (10 / 12 / 14 / 16 / 18 / 20, плюс 24 и 512). На экране линия выходит от 1.05px до 2.06px. `linecap` и `linejoin` round/round только у 30 из 53 инлайн-SVG.
29. **SVG и символ для одного смысла:** `AlertIcon` против `⚠` (7 мест), `ExternalIcon` против `↗` (23), `TrashIcon` против `🗑` и `×`, `ChevronLeftIcon` против `←`, «+» текстом в 10 кнопках против SVG у «Новой сметы». Эмодзи шагов агента продублированы: AgentSteps.tsx:5-8 (16 ключей) и Thread.tsx:13 (17 ключей).
30. **Иконки на подложках:**
    - квадратные подложки — 30 / 32 / 34 / 60px, radius 8 или 12px;
    - круглые — 16 / 20 / 22 / 28 / 30 / 38 / 40 / 42 / 48px;
    - доля иконки в подложке — от 0.458 до 0.75.

**E. Поля, статусы, метки**

31. **Рамка поля двух цветов:** `#8a918c` (`--tf-border-strong`, контраст 3.23) у базового поля, drawer, шапки сметы, НКТ и базы документов; `#e3e6e2` (`--tf-border`, рамка карточки) примерно у 25 вариантов — поиск, параметры, сотрудники, керамика, решения, бюджет, утильсбор.
32. **Фокус — 4 вида:**
    - `outline: 2px solid var(--tf-focus-ring)` + зелёная рамка — 27 раз;
    - `outline: 2px solid var(--tf-green)` — 21 раз, а в utilFee.css:198 с `offset -2px`;
    - `box-shadow: 0 0 0 3px var(--tf-focus-ring)` — 9 раз;
    - кольцо-тень 2px (ResultStep.css) и 4px (HomePage.css).

    Плюс 4 правила `:focus-visible`, у которых та же специфичность, что у `:focus`, поэтому результат решает порядок подключения файлов.
33. **В базе нет `::placeholder` и `textarea:disabled`.** Цвет подсказки в полях: браузерный, `#5b635e` или `#626a65`.
34. **Поиск** — 17 полей `.dir-search`: у 8 нет `type="search"` и очистки, у 9 браузер рисует свой «×». У переводчика своя кнопка «×» 28px. Ещё 4 поиска сделаны вне `.dir-search` и без значка: чат 34px, ТН ВЭД-пикер 36px, утильсбор, комбобоксы.
35. **Точки-статусы вместо `.status-dot` (7px):** 6px (`.xs-dot`), 8px (`.alog-dot`, `.du-row` с серым `#8a918c`, `.home-notice-dot`), 9px (`.tr-count`), 10px (`.uf-verdict`).
36. **Свои бейджи вместо `.badge`** (22px, 11px/600, radius 999px):
    - `.directory-status` — 24px, padding `4px 8px`, line-height 1.1;
    - `.ag-pill` — 12px;
    - `.nom-ad-chip` — radius 8px.
37. **Один статус в разной форме:**
    - смета «Черновик» — нейтральный бейдж в сайдбаре, но жёлтая warn-точка на главной;
    - решение — точка в списке и бейдж в карточке журнала;
    - НКТ — в nct.ts:9 комментарий говорит `.badge`, а выводится `.status-dot`;
    - у керамики вторая система подписей, с эмодзи (matchGroups.ts:139).
38. **Цвет тона статуса дублируется:**
    - жёлтый для точек и иконок — `--tf-warn-dot #e0a21b` и `--tf-ai #c98a12`: в одной колонке `.rs-state` warn — `#e0a21b`, todo — `#c98a12`;
    - зелёный «ок» — `#1c6b43` (`--tf-ok`) и `#1e5b3c` (`--tf-green`) в `.alog-dot.on`, `.ag-pill.fits`, `.directory-status`, `.drawer-status`;
    - переменная тона называется по-разному: `--tone`, `--st`, `--uf-state`.
39. **Чипы** — 4 радиуса (999 / 8 / 5 / 4px), 3 размера шрифта (11 / 12 / 13px). Чипы-кнопки: `.cer-chip` 28px 11/600, `.rv-pchip` 28px 12/500, `.emp-count` 30px с рамкой `#5b635e`, `.rc-steps` 30px 12/600.
40. **Счётчики** — 5 видов: `.dir-count`, `.ec-tab span` (`rgba(0, 0, 0, .06)`, line-height 18px), `.est-step-count` 12px, `.cer-seg-count` и `.tr-filter-count` без пилюли.
41. **Коды ТН ВЭД:**
    - 6 мест выводят код шрифтом `--tf-num` вместо `--tf-mono`: ReferenceChat.css:65, DataUpdatesPage.css:46, documentsBase.css:24 и :62, utilFee.css:56; в НКТ — Golos;
    - размеры 11 / 12 / 13 / 14 / 16 / 24px и `.95em`;
    - веса 400 / 500 / 600, letter-spacing 0 / .01em / .02em;
    - без разбивки на группы — НКТ, сверка экспорта, правка кода в решении;
    - разбивка 4-2-3-1 написана 4 раза: `formatCode`, `spaced` ×2, `groupCode`, `formatMeasureCode`.

**F. Токены и сырые значения**

42. **Светлые фоны, которые на глаз не различаются:** `#eef0ed` / `#eff2ee` / `#edf2ee` / `#f1f3f0` (ΔE 0.72–1.32), `#f6f7f5` ↔ `#f6f8f6` (ΔE 0.44). Серые тексты `#4f5752` / `#5b635e` / `#626a65` отличаются на ΔE 3–5. Зелёных пять: `#1e5b3c`, `#174a30`, `#1c6b43`, `#2f7553` (захардкожен в `.eyebrow`), `#a8dcbd` (GoodsCalculator.css:50). Логотип `tradeflow-c.svg` (`#10B981` → `#047857`) не совпадает с `--tf-green #1e5b3c`.
43. **`#fff` захардкожен 31 раз** в 19 файлах. Чаще всего это белый текст на зелёном, а токена вида «текст на акценте» нет. Белые полупрозрачные слои — 9 значений альфы. Цвет `#5b635e` вшит хексом в 6 data-URI стрелок (base.css:129/141, ExcelPreview.css:40, nct.css:81/88/101).
44. **Скругления — 9 значений:** 2, 3, 4, 5, 6, 8, 12, 16px и 999px/50%. Вне токенов — 2, 3, 5, 6, 16px. У кнопок встречается 8 скруглений: 0, 4, 5, 6, 8, 12, 999px, 50%.
45. **Тени — 22 значения.** Токенов 3, вне токенов `-12px 0 32px rgba(23, 32, 27, .16)`. Полоса слева — `inset 2px` и `inset 3px`.
46. **Мелкие шкалы без токенов:**
    - line-height — 23 значения;
    - letter-spacing — 9 (для заглавных надписей .02 / .03 / .04 / .05 / .06em, причём `.04em` и `0.04em` записаны по-разному);
    - transition — 20 вариантов, длительности .1 / .12 / .15 / .3s;
    - прозрачность «отключено» — .45 / .5 / .55 / .6 / .7; у `.button-link:disabled` цвет `#626a65` плюс opacity .45, то есть кнопка гаснет дважды;
    - z-index — сырые 1–6 рядом с токенами 40 / 60 / 70 / 100;
    - padding — 141 уникальное значение, вне сетки 4px встречаются 1, 2, 3, 5, 6, 7, 10, 11, 14, 15, 18, 22, 26, 30, 38, 42, 50, 70.
47. **У карточек 9 разных внутренних отступов** при одинаковых рамке, радиусе и фоне. `.rv-card` 8px перебит на 12px (goods.css:21 → ReviewStep.css:93).
48. **Загрузка на кнопках** показывается только сменой текста на «…» плюс `disabled` (33 места). Спиннера в кнопках нет, хотя `.goods-spinner` существует, `aria-busy` нет нигде. Формы слов вперемешку: «Сохраняем…» ×7 / «Сохранение…» ×1, «Загрузка…» ×4 / «Загружаем…» ×2, «Обновляем…» / «Обновление…», «Перевожу…» / «Переводим…» / «Перевод…».
49. **Подсказки** — атрибут `title` 350 раз в 94 файлах. Своя всплывающая подсказка одна: `.rs-sum-tip`.
50. **Шрифт вне токенов:** `font-weight: 700` inline в TaggedText.tsx, `.95em` в CopyCode.css:7, canvas `'600 13px "JetBrains Mono"'` (RoadGame.tsx:122). Пять `!important` на `font-size`.

### 8.2. Какие общие компоненты уже есть

| Компонент / класс | Где | Сколько раз используется | Что дублирует его по месту |
|---|---|---|---|
| Кнопки `button`, `.secondary`, `.danger`, `.icon-button`(`.ghost`, `.sm`), `.button-link` | base.css:184-213 | 337 `<button>` в 89 файлах | 40 строк классов «в обход» (таблица 2.3, часть строк объединяет несколько классов), 8 кнопок-label, 8 миниатюр-кнопок, 8 пунктов меню, 4 вида чипов-кнопок |
| React-компонента `<Button>` | **нет** | — | — |
| `.badge`, `.status-dot` | base.css:216-228 | основной способ | 5 размеров своих точек, 3+ своих бейджа, вторая система у керамики |
| Поля `input / textarea / select`, `label` | base.css:94-166 | по умолчанию | ~25 вариантов с рамкой `--tf-border`, 11 высот |
| `AppHeader` (+ RatesConverter, HintsPanel) | shared/components/AppHeader | все страницы | — |
| `PageHead` | shared/components/PageHead | большинство страниц | 2 вида ссылки «назад» |
| `Modal` | shared/components/Modal | 3 | `RowPhotos`, рамка `PhotoLightbox` |
| `Drawer` | shared/components/Drawer | 15 | `RowPanel`, `AgentPanel`, `.es-panel`, `.rc-history` |
| `PhotoLightbox` | shared/components/PhotoLightbox | — | `RowPhotos` |
| `DropZone` | shared/components/DropZone | — | `.ec-drop`, 8 кнопок-label выбора файла |
| `CopyCode` / `CopyButton` / `CopyColumn` / `CopyIcon` | shared/components/CopyCode | — | `CopyIcon` в icons.tsx |
| `NumberField`, `LinkText` | shared/components | — | — |
| `icons.tsx` | shared/components/icons.tsx | в основном НКТ | 53 инлайн-SVG по месту, 7 крестиков, 6 шевронов, 3 `CheckIcon` |
| `.dir-seg` (вкладки и сегменты), `.dir-count` | list-page.css:44-47 | 24 | `.cer-tabs a`, `.est-steps`, 5 видов счётчиков |
| `.dir-table`, `.sheet` | list-page.css, sheet.css | — | 13 реализаций таблиц, `.ec-table` и `.rs-table` без `.sheet`, старое правило `.goods-page table` |
| `.banner` (тост) | app-shell.css:18-47 | 22 вхождения в 16 файлах | `.tr-toast`, `.nct-toast`, `.code-notice` |
| `.goods-spinner` | — | 1 | в кнопках не используется |
| `useEscape` | — | 3 (Modal, Drawer, PhotoLightbox) | логика «клик мимо + Esc» в 13 файлах |

**Общего компонента нет, есть только локальные реализации:**
- выпадающее меню / поповер — 19;
- сообщение об ошибке — 17;
- окно подтверждения — нет, вместо него `window.confirm` ×31;
- полоса прогресса — 5;
- пагинация — 2 схемы / 5 подвалов;
- пустой экран — около 20;
- индикатор «печатает» — 2;
- пульсация — 3;
- всплывающая подсказка — 1, остальное через `title`;
- переключатель (switch) — нет.
