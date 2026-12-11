import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, as } from '../../support/fixtures'
import { E2E } from '../../support/users'
import { CODE_PLASTIC, CODE_TOYS, COL, cell, createEstimate, deleteEstimate, item, mockNbk, mockTrademarksEmpty, seedDraft } from '../../support/goods-ui'

// ИИ на этапах сметы — только на подставных ответах (page.route): подбор кода агентом для строки,
// подбор цен под кассу «По товарам». Настоящие DeepSeek и Gemini не вызываются; без подстановки
// фикстура отвечает 503 «ИИ отключён».
test.use(as('invoicer'))

const created: number[] = []
test.afterEach(async ({ apiAs }) => {
  const api = await apiAs('invoicer')
  for (const id of created.splice(0)) await deleteEstimate(api, id)
})

test.beforeEach(async ({ page }) => {
  await mockNbk(page)
  await mockTrademarksEmpty(page)
})

async function openSeeded(page: Page, api: APIRequestContext, items: Record<string, unknown>[]) {
  const estimate = await createEstimate(api)
  created.push(estimate.id)
  await seedDraft(api, estimate.id, items)
  await page.goto(`/estimates/goods/${estimate.id}`)
  await expect(cell(page, COL.name, 0)).toBeVisible()
  return estimate.id
}

const SESSION = 777
const now = () => new Date().toISOString()

// Подставной агент: сессия строки, ответ «Подобрать код» и применение. Возвращает тела запросов.
async function mockAgent(page: Page, estimateId: number, itemId: string, suggested: string) {
  const calls: Record<string, unknown[]> = { start: [], begin: [], apply: [] }
  const agentItem = { name: `${E2E} товар 1`, supplierName: '', code: CODE_PLASTIC, quantity: '10', places: '1', grossKg: '5', netKg: '4', pricePerUnit: '2', unit: 'шт' }
  const base = { id: SESSION, mode: 'row', estimateId, itemId, error: '', item: agentItem, steps: 0, runs: 0, costUsd: '0', tokens: 0, model: 'mock', createdAt: now(), updatedAt: now() }
  const input = { id: 1, kind: 'input', content: { item: agentItem, photos: 0, ai: false }, createdAt: now() }
  const match = { id: 2, kind: 'match', content: { matches: [], skipped: false }, createdAt: now() }
  const result = {
    description: `${E2E}: пластиковая игрушка-самокат для детей`,
    candidates: [
      { code: suggested, verdict: 'fits', quote: 'Трехколесные велосипеды, самокаты', quoteSource: 'name', reason: 'Это детский самокат', check: '', pageOpened: true, nomenclature: null },
      { code: CODE_PLASTIC, verdict: 'no', quote: '', quoteSource: '', reason: 'Не изделие из пластмассы общего назначения', check: '', pageOpened: false, nomenclature: null },
    ],
    name: 'Самокат детский', notes: '', droppedCodes: [], quotesRemoved: 0, confidence: 'high', confidenceReason: 'Совпадает наименование позиции',
  }
  let session: Record<string, unknown> | null = null

  await page.route(/\/api\/tnved-agent\/status/, (route) => route.fulfill({ json: { configured: true, model: 'mock', vision: false, dailyLimit: 100, usedToday: 3 } }))
  await page.route(/\/api\/tnved-agent\/sessions(\/\d+(\/\w+)?)?(\?.*)?$/, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path.endsWith('/sessions')) {
      return route.fulfill({ json: { items: session ? [{ sessionId: SESSION, itemId, status: session.status, bestCode: session.status === 'done' ? suggested : '', verdict: session.status === 'done' ? 'fits' : '' }] : [] } })
    }
    if (request.method() === 'POST' && path.endsWith('/sessions')) {
      calls.start.push(request.postDataJSON())
      session = { ...base, status: 'ready', result: null, messages: [input, match] }
      return route.fulfill({ json: session })
    }
    if (request.method() === 'POST' && path.endsWith('/begin')) {
      calls.begin.push(path)
      session = { ...base, status: 'done', runs: 1, steps: 3, result, messages: [input, match, { id: 3, kind: 'start', content: {}, createdAt: now() },
        { id: 4, kind: 'tool', content: { tool: 'search_nomenclature', label: 'Поиск в номенклатуре', detail: 'самокат' }, createdAt: now() },
        { id: 5, kind: 'result', content: result, createdAt: now() }] }
      return route.fulfill({ json: session })
    }
    if (request.method() === 'POST' && path.endsWith('/apply')) {
      calls.apply.push(request.postDataJSON())
      return route.fulfill({ json: { id: 1, code: suggested } })
    }
    if (request.method() === 'GET' && session) return route.fulfill({ json: session })
    return route.fulfill({ status: 404, json: { error: { message: 'нет в подставном агенте' } } })
  })
  return calls
}

test('чат строки: поиск в базе → «Подобрать код» → предложение → «Применить код» меняет код строки', async ({ page, apiAs }) => {
  const api = await apiAs('invoicer')
  const estimate = await createEstimate(api)
  created.push(estimate.id)
  await seedDraft(api, estimate.id, [item(0, { code: CODE_PLASTIC })])
  const calls = await mockAgent(page, estimate.id, 'e2e-row-0', CODE_TOYS)
  await page.goto(`/estimates/goods/${estimate.id}`)
  await expect(cell(page, COL.code, 0)).toContainText('3926 90 970 9')

  // Значок агента — у кода строки.
  await cell(page, COL.code, 0).locator('[data-act="agent"]').click({ force: true })
  const panel = page.getByRole('complementary', { name: 'Подбор кода' })
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('Строка 1 из 1')
  await expect(panel).toContainText('Подборов сегодня: 3 из 100')
  expect(calls.start).toHaveLength(1)
  expect(calls.start[0]).toMatchObject({ estimateId: estimate.id, itemId: 'e2e-row-0', item: { name: `${E2E} товар 1`, code: CODE_PLASTIC } })

  await panel.getByRole('button', { name: 'Подобрать код' }).click()
  expect(calls.begin).toHaveLength(1)
  await expect(panel.getByRole('heading', { name: 'Предложение агента' })).toBeVisible()
  await expect(panel).toContainText('Отличается от кода из файла')
  await expect(panel).toContainText('Не подходят: 3926 90 970 9')

  await panel.getByRole('button', { name: 'Применить код' }).first().click()
  await expect(panel).toContainText('✓ Код применён к строке')
  expect(calls.apply).toHaveLength(1)
  expect(calls.apply[0]).toMatchObject({ code: CODE_TOYS })

  await expect(cell(page, COL.code, 0)).toContainText('9503 00 700 0')
  await expect(cell(page, COL.duty, 0)).toContainText('10%')

  // Esc закрывает панель.
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})

test('«Подобрать коды ИИ» для строк без кода: подтверждение и запуск с auto', async ({ page, apiAs }) => {
  const api = await apiAs('invoicer')
  const estimate = await createEstimate(api)
  created.push(estimate.id)
  await seedDraft(api, estimate.id, [item(0, { code: CODE_PLASTIC }), item(1)])
  const calls = await mockAgent(page, estimate.id, 'e2e-row-1', CODE_TOYS)
  await page.goto(`/estimates/goods/${estimate.id}`)

  const dialogs: string[] = []
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.accept() })
  await page.getByRole('button', { name: 'Подобрать коды ИИ (1)' }).click()
  await expect.poll(() => calls.start.length).toBe(1)
  expect(dialogs[0]).toContain('Подобрать коды для 1 строк без кода?')
  expect(calls.start[0]).toMatchObject({ itemId: 'e2e-row-1', auto: true })
})

test('ИИ недоступен (сервер ответил ошибкой) — чат строки показывает ошибку', async ({ page, apiAs }) => {
  // Только статус «настроен»; запуск подбора отвечает 503 из общей фикстуры.
  await page.route(/\/api\/tnved-agent\/status/, (route) => route.fulfill({ json: { configured: true, model: 'mock', vision: false, dailyLimit: 100, usedToday: 0 } }))
  await page.route(/\/api\/tnved-agent\/sessions\?estimateId=/, (route) => route.fulfill({ json: { items: [] } }))
  const api = await apiAs('invoicer')
  await openSeeded(page, api, [item(0, { code: CODE_PLASTIC })])
  await cell(page, COL.code, 0).locator('[data-act="agent"]').click({ force: true })
  const panel = page.getByRole('complementary', { name: 'Подбор кода' })
  await expect(panel.getByRole('alert')).toContainText('ИИ отключён в E2E')
})

test('агент не настроен на сервере — кнопка подбора неактивна и есть пояснение', async ({ page, apiAs }) => {
  await page.route(/\/api\/tnved-agent\/status/, (route) => route.fulfill({ json: { configured: false, model: '', vision: false, dailyLimit: 0, usedToday: 0 } }))
  await page.route(/\/api\/tnved-agent\/sessions\?estimateId=/, (route) => route.fulfill({ json: { items: [] } }))
  const api = await apiAs('invoicer')
  await openSeeded(page, api, [item(0, { code: CODE_PLASTIC })])
  await cell(page, COL.code, 0).locator('[data-act="agent"]').click({ force: true })
  const panel = page.getByRole('complementary', { name: 'Подбор кода' })
  await expect(panel).toContainText('Подбор кода не настроен')
  await expect(panel.getByRole('button', { name: 'Подобрать код' })).toBeDisabled()
})

// ── Подбор цен под кассу (этап «Результат») ──

// Две строки с кодами и без цены: этап «Результат» после «Рассчитать».
async function resultWithoutPrices(page: Page, api: APIRequestContext) {
  await openSeeded(page, api, [
    item(0, { code: CODE_PLASTIC, pairs: '100', grossKg: '55', netKg: '50', pricePerPair: '', sourcePricePerPair: '' }),
    item(1, { code: CODE_TOYS, pairs: '20', grossKg: '44', netKg: '40', pricePerPair: '', sourcePricePerPair: '' }),
  ])
  await page.getByRole('button', { name: /^Рассчитать/ }).click()
  await expect(page.getByRole('region', { name: 'Итоги расчёта' })).toBeVisible()
  await page.getByLabel('Касса растаможки, USD').fill('1000')
}

// Остаток кассы «ещё N» после подбора. По умолчанию недостача 35–45 USD (BUDGET_MIN_GAP/MAX_GAP;
// в docs/STATUS.md до сих пор написано 20–30).
const GAP_MIN = 35
const GAP_MAX = 45
async function restUsd(page: Page) {
  const text = await page.locator('.budget-rest').innerText()
  expect(text).toMatch(/^ещё /)
  return Number(text.replace(/[^\d,]/g, '').replace(',', '.'))
}

test('математический подбор под кассу (без ИИ): итог меньше кассы на 35–45 USD', async ({ page, apiAs }) => {
  const api = await apiAs('invoicer')
  await resultWithoutPrices(page, api)
  let aiCalls = 0
  page.on('request', (request) => { if (request.url().includes('/price-weights')) aiCalls++ })

  await page.getByRole('button', { name: 'Другие способы подбора цен' }).click()
  const settings = page.getByRole('dialog', { name: 'Подбор цен' })
  await expect(settings.getByRole('radio', { name: 'Меньше кассы' })).toHaveAttribute('aria-checked', 'true')
  await expect(settings.getByLabel('Разница с кассой от, USD')).toHaveValue(String(GAP_MIN))
  await expect(settings.getByLabel('Разница с кассой до, USD')).toHaveValue(String(GAP_MAX))
  await settings.getByRole('button', { name: 'Математический подбор' }).click()

  await expect(page.locator('.budget-rest')).toBeVisible({ timeout: 30_000 })
  const rest = await restUsd(page)
  expect(rest).toBeGreaterThanOrEqual(GAP_MIN)
  expect(rest).toBeLessThanOrEqual(GAP_MAX)
  expect(aiCalls, 'математический подбор не зовёт ИИ').toBe(0)

  // Отмена подбора возвращает пустые цены.
  await page.getByRole('button', { name: 'Другие способы подбора цен' }).click()
  await page.getByRole('dialog', { name: 'Подбор цен' }).getByRole('button', { name: 'Отменить подбор цен' }).click()
  await expect(page.getByRole('region', { name: 'Итоги расчёта' })).toContainText('расчёт не завершён')
})

test('подбор «По товарам» (ИИ, подставной ответ): цены с пояснением и точкой «Цена оценена ИИ»', async ({ page, apiAs }) => {
  let checks = 0
  page.on('request', (request) => { if (request.url().includes('/price-check')) checks++ })
  const asked: unknown[] = []
  await page.route(/\/api\/estimates\/price-weights/, async (route) => {
    const body = route.request().postDataJSON() as { groups: Array<{ code: string; products: Array<{ id: string }> }> }
    asked.push(body)
    const prices = body.groups.flatMap((group) => group.products.map((product) => ({ id: product.id, code: group.code, unitPrice: group.code === CODE_TOYS ? 20 : 2, reason: `${E2E} оценка цены` })))
    await route.fulfill({ json: { prices } })
  })
  const api = await apiAs('invoicer')
  await resultWithoutPrices(page, api)

  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-rest')).toBeVisible({ timeout: 30_000 })
  expect(asked).toHaveLength(1)
  const rest = await restUsd(page)
  expect(rest).toBeGreaterThanOrEqual(GAP_MIN)
  expect(rest).toBeLessThanOrEqual(GAP_MAX)
  await expect(page.getByRole('img', { name: 'Цена оценена ИИ' })).toHaveCount(2)
  // Фильтр строк — радиогруппа «Какие строки показать» (раньше были вкладки).
  await expect(page.getByRole('radio', { name: /Цена оценена\s*2/ })).toBeVisible()
  expect(checks, 'два товара — проверки цен ИИ нет').toBe(0)
  await expect(page.getByText('Проверка ИИ: выбросов нет')).toHaveCount(0)
})

test('подбор «По товарам» при недоступном ИИ: сообщение и цены подобраны обычным способом', async ({ page, apiAs }) => {
  const api = await apiAs('invoicer')
  await resultWithoutPrices(page, api)
  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-notice')).toContainText('Подбор по товарам недоступен (ИИ отключён в E2E), цены подобраны обычным способом', { timeout: 30_000 })
  const rest = await restUsd(page)
  expect(rest).toBeGreaterThanOrEqual(GAP_MIN)
  expect(rest).toBeLessThanOrEqual(GAP_MAX)
})

// ── Проверка цен ИИ после подбора «По товарам» (от трёх товаров) ──

type CheckBody = { currency: string; groups: Array<{ code: string; unit: string; products: Array<{ id: string; name: string; unitPrice: number }> }> }

// Четыре товара без цены (два кода по два товара), касса 1000 USD, подставная оценка цен.
async function fourWithoutPrices(page: Page, api: APIRequestContext) {
  await page.route(/\/api\/estimates\/price-weights/, async (route) => {
    const body = route.request().postDataJSON() as CheckBody
    const prices = body.groups.flatMap((group) => group.products.map((product) => ({ id: product.id, code: group.code, unitPrice: group.code === CODE_TOYS ? 20 : 2, reason: `${E2E} оценка цены` })))
    await route.fulfill({ json: { prices } })
  })
  const id = await openSeeded(page, api, [
    item(0, { code: CODE_PLASTIC, pairs: '100', grossKg: '55', netKg: '50', pricePerPair: '', sourcePricePerPair: '' }),
    item(1, { code: CODE_PLASTIC, pairs: '50', grossKg: '30', netKg: '25', pricePerPair: '', sourcePricePerPair: '' }),
    item(2, { code: CODE_TOYS, pairs: '20', grossKg: '44', netKg: '40', pricePerPair: '', sourcePricePerPair: '' }),
    item(3, { code: CODE_TOYS, pairs: '30', grossKg: '33', netKg: '30', pricePerPair: '', sourcePricePerPair: '' }),
  ])
  await page.getByRole('button', { name: /^Рассчитать/ }).click()
  await expect(page.getByRole('region', { name: 'Итоги расчёта' })).toBeVisible()
  await page.getByLabel('Касса растаможки, USD').fill('1000')
  return id
}

const FIXED_NAME = `${E2E} товар 3`
const FIX_REASON = `${E2E} игрушки такого веса стоят дешевле`
// Поле цены строки результата (index с нуля).
const priceField = (page: Page, index: number) => page.getByLabel(new RegExp(`^Цена за единицу, USD, строка ${index + 1}:`))

// Подставная проверка: товар FIXED_NAME дешевле подобранной цены в 3,5 раза. Цена ИИ с третьим знаком
// «…4» — на экране она должна стать округлённой вниз до двух знаков (shown).
async function mockCheckOneOutlier(page: Page) {
  const asked: CheckBody[] = []
  const fix = { shown: '' }
  await page.route(/\/api\/estimates\/price-check/, async (route) => {
    const body = route.request().postDataJSON() as CheckBody
    asked.push(body)
    const prices = body.groups.flatMap((group) => group.products.filter((product) => product.name === FIXED_NAME).map((product) => {
      const cents = Math.floor(product.unitPrice / 3.5 * 100)
      // Как в поле цены: без лишних нулей («20», «7,1»).
      fix.shown = String(cents / 100).replace('.', ',')
      return { id: product.id, code: group.code, unitPrice: cents / 100 + 0.004, reason: FIX_REASON }
    }))
    await route.fulfill({ json: { prices } })
  })
  return { asked, fix }
}

// Подобранная цена FIXED_NAME из тела запроса проверки — как в подсказке: запятая, без хвостовых нулей.
const checkedPrice = (body: CheckBody) =>
  String(body.groups.flatMap((group) => group.products).find((product) => product.name === FIXED_NAME)?.unitPrice).replace('.', ',')

async function expectRestInGap(page: Page) {
  const rest = await restUsd(page)
  expect(rest).toBeGreaterThanOrEqual(GAP_MIN)
  expect(rest).toBeLessThanOrEqual(GAP_MAX)
}

test('проверка цен ИИ: выброс исправлен — цена ИИ в строке, точка «Проверка ИИ: …», остальные подобраны под кассу', async ({ page, apiAs }) => {
  const { asked, fix } = await mockCheckOneOutlier(page)
  const api = await apiAs('invoicer')
  await fourWithoutPrices(page, api)

  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-notice')).toContainText('Проверка ИИ исправила цены (1):', { timeout: 30_000 })
  expect(asked).toHaveLength(1)
  expect(asked[0].currency).toBe('USD')
  const products = asked[0].groups.flatMap((group) => group.products)
  expect(products.map((product) => product.name).sort()).toEqual([1, 2, 3, 4].map((n) => `${E2E} товар ${n}`))
  for (const product of products) expect(product.unitPrice, product.name).toBeGreaterThan(0)

  expect(fix.shown).toMatch(/^\d+(,\d{1,2})?$/)
  // «Было» — подобранная цена товара, отправленная на проверку; «стало» — цена в строке.
  const was = checkedPrice(asked[0])
  await expect(page.locator('.budget-notice')).toHaveText(`Проверка ИИ исправила цены (1): ${FIXED_NAME} ${was} → ${fix.shown}`)
  await expect(priceField(page, 2)).toHaveValue(fix.shown)
  await expect(page.getByRole('img', { name: 'Цена оценена ИИ', exact: true })).toHaveCount(3)
  const fixedRow = page.getByRole('row').filter({ hasText: FIXED_NAME })
  await expect(fixedRow.getByRole('img', { name: 'Цена оценена ИИ', exact: true })).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'Цена исправлена проверкой ИИ' })).toHaveCount(1)
  await expect(fixedRow.getByRole('img', { name: 'Цена исправлена проверкой ИИ' }))
    .toHaveAttribute('title', `Проверка ИИ: было ${was}, ИИ поставил ${fix.shown} — ${FIX_REASON}`)  // У остальных — пояснение первого ответа ИИ.
  await expect(page.getByRole('row').filter({ hasText: `${E2E} товар 1` }).getByRole('img', { name: 'Цена оценена ИИ' }))
    .toHaveAttribute('title', `Цена оценена ИИ: ${E2E} оценка цены`)
  await expectRestInGap(page)
})

test('проверка цен ИИ хранится в смете: повторный подбор с другой кассой и после перезагрузки — без запроса, правка в той же пропорции', async ({ page, apiAs }) => {
  const { asked, fix } = await mockCheckOneOutlier(page)
  const api = await apiAs('invoicer')
  const id = await fourWithoutPrices(page, api)
  const priceOf = async (index: number) => Number((await priceField(page, index).inputValue()).replace(/\s/g, '').replace(',', '.'))

  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-notice')).toContainText('Проверка ИИ исправила цены (1):', { timeout: 30_000 })
  expect(asked).toHaveLength(1)
  await expect(page.locator('.budget-notice')).toHaveText(`Проверка ИИ исправила цены (1): ${FIXED_NAME} ${checkedPrice(asked[0])} → ${fix.shown}`)
  await expect(priceField(page, 2)).toHaveValue(fix.shown)
  // Исправленный товар к другому товару того же кода (подобран заново вторым подбором).
  const ratio1000 = await priceOf(2) / await priceOf(3)

  // Подбор поверх цен: подтверждение «Заменить», цены возвращаются к файлу, подбор заново — другая касса.
  // Сначала фокус: при фокусе поле меняет «1 000» на «1000», выделение fill сбрасывается, и без клика
  // ввод дописывался бы в конец («10 001 200»).
  const cash = page.getByLabel('Касса растаможки, USD')
  await cash.click()
  await cash.fill('1200')
  await expect(cash).toHaveValue('1200')
  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Заменить' }).click()
  await expect(page.locator('.budget-rest')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.budget-notice')).toContainText('Проверка ИИ исправила цены (1):')
  await expectRestInGap(page)
  expect(asked, 'тот же состав товаров — проверка не повторяется').toHaveLength(1)
  // Правка относительная: цена исправленного товара растёт вместе с уровнем цен, а не остаётся прежней.
  // Сверка — отношением к другому товару того же запуска: при оплате, линейной по стоимости, оно не
  // зависит от кассы. Допуск 1% — разница с кассой гуляет в окне 35–45 USD, цены округлены до центов
  // (на прогоне отличие ~0,0005%); с прежней «той же» ценой отношение сдвинулось бы на ~20%.
  // Ниже — та же касса 1200 после перезагрузки: цена совпадает с этой.
  const shown = await priceField(page, 2).inputValue()
  expect(await priceOf(2)).toBeGreaterThan(Number(fix.shown.replace(',', '.')))
  expect(Math.abs(await priceOf(2) / await priceOf(3) / ratio1000 - 1)).toBeLessThan(0.01)

  // Ответ проверки — в смете на сервере; после перезагрузки повторный подбор тоже без запроса.
  await expect.poll(async () => JSON.stringify(await (await api.get(`/api/goods-estimates/${id}`)).json()), { timeout: 20_000 }).toContain(FIX_REASON)
  await expect(page.locator('.rs-save-state')).toContainText('Сохранено', { timeout: 20_000 })
  await page.reload()
  await expect(page.getByRole('region', { name: 'Итоги расчёта' })).toBeVisible()
  await expect(priceField(page, 2)).toHaveValue(shown)
  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Заменить' }).click()
  await expect(page.locator('.budget-rest')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.budget-notice')).toContainText('Проверка ИИ исправила цены (1):')
  await expect(priceField(page, 2)).toHaveValue(shown)
  await expectRestInGap(page)
  expect(asked, 'после перезагрузки ответ проверки взят из сметы').toHaveLength(1)
})

test('проверка цен ИИ: «Вернуть прежнюю цену» — без подтверждения, цена первого подбора, правка больше не применяется', async ({ page, apiAs }) => {
  const { asked, fix } = await mockCheckOneOutlier(page)
  const api = await apiAs('invoicer')
  const id = await fourWithoutPrices(page, api)
  const priceOf = async (index: number) => Number((await priceField(page, index).inputValue()).replace(/\s/g, '').replace(',', '.'))
  const fixedRow = page.getByRole('row').filter({ hasText: FIXED_NAME })
  const checkedDots = page.locator('.ai-dot--checked')

  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-notice')).toContainText('Проверка ИИ исправила цены (1):', { timeout: 30_000 })
  const was = checkedPrice(asked[0])
  await expect(page.locator('.budget-notice')).toHaveText(`Проверка ИИ исправила цены (1): ${FIXED_NAME} ${was} → ${fix.shown}`)
  await expect(priceField(page, 2)).toHaveValue(fix.shown)
  await expect(fixedRow.locator('.ai-dot--checked')).toHaveCount(1)

  // Карточка строки — щелчок по номеру строки; под заметкой проверки — «Вернуть прежнюю цену».
  await fixedRow.locator('td.rs-num').click()
  const card = page.locator('aside.rp')
  await expect(card).toContainText(`Проверка ИИ: было ${was}, ИИ поставил ${fix.shown} — ${FIX_REASON}`)
  await card.getByRole('button', { name: 'Вернуть прежнюю цену' }).click()

  // Окна подтверждения нет: подбор идёт сразу, у строки — цена первого подбора («было»), точка обычная.
  await expect(page.getByRole('button', { name: 'Заменить' })).toHaveCount(0)
  await expect(page.locator('.budget-notice')).toHaveText('Проверка ИИ: правок нет, отменено вами: 1', { timeout: 30_000 })
  await expect(priceField(page, 2)).toHaveValue(was)
  await expect(checkedDots).toHaveCount(0)
  await expect(fixedRow.getByRole('img', { name: 'Цена оценена ИИ', exact: true })).toHaveCount(1)
  await expectRestInGap(page)
  expect(asked, 'сохранённый ответ проверки не запрашивается повторно').toHaveLength(1)

  // Отмена — в смете на сервере: после перезагрузки и подбора с другой кассой правка тоже не применяется.
  await expect.poll(async () => JSON.stringify(await (await api.get(`/api/goods-estimates/${id}`)).json()), { timeout: 20_000 }).toContain('"rejected":[')
  await expect(page.locator('.rs-save-state')).toContainText('Сохранено', { timeout: 20_000 })
  await page.reload()
  await expect(page.getByRole('region', { name: 'Итоги расчёта' })).toBeVisible()
  const cash = page.getByLabel('Касса растаможки, USD')
  await cash.click()
  await cash.fill('1200')
  await expect(cash).toHaveValue('1200')
  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Заменить' }).click()
  // Цены ставятся в строки только в конце подбора: цена выше «было» — подбор с кассой 1200 закончен
  // (с правкой ИИ она была бы примерно в 3,5 раза ниже).
  await expect.poll(() => priceOf(2), { timeout: 30_000 }).toBeGreaterThan(Number(was.replace(',', '.')))
  await expect(page.locator('.budget-notice')).toHaveText('Проверка ИИ: правок нет, отменено вами: 1')
  await expect(checkedDots).toHaveCount(0)
  await expectRestInGap(page)
  expect(asked, 'тот же состав товаров — проверка не повторяется').toHaveLength(1)
})

test('проверка цен ИИ недоступна: сообщение, цены первого подбора остаются', async ({ page, apiAs }) => {
  let checks = 0
  await page.route(/\/api\/estimates\/price-check/, async (route) => {
    checks++
    await route.fulfill({ status: 503, json: { error: { message: 'ИИ недоступен', code: 'ai_unavailable' } } })
  })
  const api = await apiAs('invoicer')
  await fourWithoutPrices(page, api)

  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-notice')).toHaveText('Проверка цен ИИ не выполнена (ИИ недоступен), цены оставлены как подобраны', { timeout: 30_000 })
  expect(checks).toBe(1)
  await expectRestInGap(page)
  for (const index of [0, 1, 2, 3]) await expect(priceField(page, index)).toHaveValue(/^\d+(,\d{1,2})?$/)
  await expect(page.getByRole('img', { name: 'Цена оценена ИИ' })).toHaveCount(4)
  await expect(page.locator('.ai-dot[title*="Проверка ИИ"]')).toHaveCount(0)

  // Ответ не сохранён — следующий подбор спрашивает проверку снова.
  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Заменить' }).click()
  await expect.poll(() => checks, { timeout: 30_000 }).toBe(2)
})

test('проверка цен ИИ: спорных цен больше половины — ни одна не применена', async ({ page, apiAs }) => {
  const asked: CheckBody[] = []
  await page.route(/\/api\/estimates\/price-check/, async (route) => {
    const body = route.request().postDataJSON() as CheckBody
    asked.push(body)
    // Три товара из четырёх «в 4 раза дешевле» (проверка только снижает, от ×3).
    const prices = body.groups.flatMap((group) => group.products.map((product) => ({ id: product.id, code: group.code, unitPrice: product.unitPrice / 4, reason: `${E2E} дешевле` }))).slice(0, 3)
    await route.fulfill({ json: { prices } })
  })
  const api = await apiAs('invoicer')
  await fourWithoutPrices(page, api)

  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-notice')).toHaveText('Проверка ИИ: спорных цен больше половины — похоже, дело в размере кассы; цены оставлены как подобраны', { timeout: 30_000 })
  expect(asked).toHaveLength(1)
  await expectRestInGap(page)
  await expect(page.locator('.ai-dot[title*="Проверка ИИ"]')).toHaveCount(0)
})

test('проверка цен ИИ: выбросов нет — подсказка, точки проверки нет, цены первого подбора', async ({ page, apiAs }) => {
  let checks = 0
  await page.route(/\/api\/estimates\/price-check/, async (route) => {
    checks++
    await route.fulfill({ json: { prices: [] } })
  })
  const api = await apiAs('invoicer')
  await fourWithoutPrices(page, api)
  // Сообщение подбора — значок в строке кассы, а не строка над таблицей: таблица не сдвигается.
  const table = page.getByRole('region', { name: 'Строки расчёта' })
  const tableTop = (await table.boundingBox())?.y

  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click()
  await expect(page.locator('.budget-notice')).toHaveText('Проверка ИИ: выбросов нет', { timeout: 30_000 })
  expect(checks).toBe(1)
  expect((await table.boundingBox())?.y, 'сообщение подбора не сдвигает таблицу').toBe(tableTop)
  await expectRestInGap(page)
  await expect(page.getByRole('img', { name: 'Цена исправлена проверкой ИИ' })).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'Цена оценена ИИ', exact: true })).toHaveCount(4)

  // Текст сообщения — в окошке по нажатию на значок; Esc закрывает.
  const notice = page.getByRole('dialog', { name: 'Сообщение подбора цен' })
  await expect(notice).toHaveCount(0)
  await page.locator('.budget-notice').click()
  await expect(notice).toBeVisible()
  await expect(notice).toHaveText('Проверка ИИ: выбросов нет')
  await page.keyboard.press('Escape')
  await expect(notice).toHaveCount(0)
})

test('подбор без кассы: курсор уходит в поле «Касса», запросов нет', async ({ page, apiAs }) => {
  const api = await apiAs('invoicer')
  await resultWithoutPrices(page, api)
  await page.getByLabel('Касса растаможки, USD').fill('')
  let calls = 0
  page.on('request', (request) => { if (request.url().includes('/api/goods/calculate') || request.url().includes('/price-weights')) calls++ })
  await page.getByRole('button', { name: 'Подобрать цены ИИ' }).click({ force: true })
  await expect(page.getByLabel('Касса растаможки, USD')).toBeFocused()
  expect(calls).toBe(0)
})
