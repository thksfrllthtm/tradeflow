import { useEffect, useRef, useState } from 'react'

// Адреса страниц приложения. Обычные пути (без #): Vite отдаёт index.html на любой путь,
// поэтому прямые ссылки и обновление страницы работают.
//   /                        — главная: быстрые действия и последние сметы
//   /estimates/goods[/id]    — сметы товаров (без номера — начальный экран новой сметы)
//   /gloves[/new|/id]        — перчатки: список партий, новая партия по файлам поставщика или сохранённая партия с ценами и документами (кому открыты сметы)
//   /directory/products      — справочник товаров
//   /directory/nomenclature  — полная номенклатура ТН ВЭД ЕАЭС (выгрузка TWS.BY)
//   /directory/trademarks    — ТРОИС: таможенный реестр объектов интеллектуальной собственности КГД
//   /decisions               — база решений «товар из инвойса → код ТН ВЭД»
//   /employees               — сотрудники и роли (только администратор)
//   /agent-log               — журнал агента ТН ВЭД: подборы всех сотрудников и теневая модель (только администратор)
//   /user-actions            — журнал действий сотрудников: изменения, вход и выход (только администратор)
//   /documents-base         — база документов: ответы «Документы для ввоза» по кодам, справки и акты (только администратор)
//   /data-updates            — обновление данных: номенклатура, перечень РК, антидемпинг, СУР, ТРОИС (только администратор)
//   /marking[/id]            — маркировки: Excel поставщика → таблица для m-ark.asia: файлы или файл (клиенту свои, администратору все); у списка ?scope= — чьи заказы, ?step= — плашка «Ваш ход», ?place= — место в полосе «Где товар» логиста, ?q= и ?page= — поиск и страница
//   /marking/acceptance      — «Приёмка» клиента: накладные от импортёра; ?id= — подробности, ?status= — вкладка, ?q= и ?page= — поиск и страница; логисту — только подробности накладной клиента (?id=), без него — /marking
//   /marking/importer-shipments — «Приёмка» импортёра: накладные от логистики; ?id= — подробности, ?place= — место в полосе «Где товар» (?status= — только у клиента), ?q= и ?page= — поиск и страница (импортёр; администратору — только с ?importer=<id>: «Приёмка» этого отключённого импортёра)
//   /marking/warehouse       — склад маркировок (только администратор): ?tab= — вкладка (totals|stuck|writeoffs|deleted|refusals), ?month= — месяц (YYYY-MM), ?by=importer — итоги по импортёрам, ?code= — поиск кода
//   /marking/warehouse/deleted/:id — удалённый заказ маркировок, только чтение (только администратор)
//   /ceramics[/base]         — подбор наименования и цены керамики (отдельно от смет)
//   /util-fee                — калькулятор утильсбора
//   /export-check            — сверка инвойса с экспортной декларацией КНР
//   /translator[/id]         — перевод Word-документов: список или документ
//   /nct[/id]                — получение NTIN: карточки товаров в НКТ по инвойсу: партии или партия (администратор и бухгалтер)
//   /login, /register        — вход и регистрация
type Route =
  | { page: 'home' }
  | { page: 'goods'; estimateId: number | null }
  | { page: 'gloves'; batch: number | 'new' | null }
  | { page: 'products' }
  | { page: 'nomenclature' }
  | { page: 'trademarks' }
  | { page: 'decisions' }
  | { page: 'employees' }
  | { page: 'agentLog' }
  | { page: 'userActions' }
  | { page: 'documentsBase' }
  | { page: 'dataUpdates' }
  | { page: 'markingRules' }
  | { page: 'marking'; fileId: number | null }
  | { page: 'acceptance' }
  | { page: 'importerShipments' }
  | { page: 'markingWarehouse' }
  | { page: 'markingDeleted'; deletedId: number }
  | { page: 'ceramics'; tab: 'match' | 'base' }
  | { page: 'utilFee' }
  | { page: 'exportCheck' }
  | { page: 'translator'; documentId: number | null }
  | { page: 'nct'; batchId: number | null }
  | { page: 'login' }
  | { page: 'register' }

// status — плашка клиента, place — место в полосе «Где товар» импортёра. q — поиск, page — страница списка. importer — чья
// «Приёмка» открыта администратору.
type TransfersQuery = { importer?: number; id?: number; status?: 'sent' | 'rejected' | 'accepted'; place?: string; q?: string; page?: number }

// Адрес «Приёмки» со строкой запроса: ?importer= — за какого импортёра действует администратор, ?id= — открыта эта накладная, ?status= — плашка клиента, ?place= — место импортёра, ?q= и
// ?page= — поиск и страница списка (первая страница в адрес не пишется).
function transfersPath(path: string, { importer, id, status, place, q, page }: TransfersQuery) {
  const query = new URLSearchParams()
  if (importer) query.set('importer', String(importer))
  if (id) query.set('id', String(id))
  if (status) query.set('status', status)
  if (place) query.set('place', place)
  if (q) query.set('q', q)
  if (page && page > 1) query.set('page', String(page))
  const text = query.toString()
  return text ? `${path}?${text}` : path
}

export const paths = {
  home: '/',
  goods: (id?: number | null) => id ? `/estimates/goods/${id}` : '/estimates/goods',
  gloves: '/gloves',
  glovesNew: '/gloves/new',
  glovesBatch: (id: number) => `/gloves/${id}`,
  products: '/directory/products',
  nomenclature: '/directory/nomenclature',
  trademarks: '/directory/trademarks',
  decisions: '/decisions',
  employees: '/employees',
  agentLog: '/agent-log',
  userActions: '/user-actions',
  documentsBase: '/documents-base',
  dataUpdates: '/data-updates',
  markingRules: '/marking-rules',
  marking: (id?: number | null) => id ? `/marking/${id}` : '/marking',
  acceptance: (query: TransfersQuery = {}) => transfersPath('/marking/acceptance', query),
  importerShipments: (query: TransfersQuery = {}) => transfersPath('/marking/importer-shipments', query),
  markingWarehouse: '/marking/warehouse',
  markingDeleted: (id: number) => `/marking/warehouse/deleted/${id}`,
  ceramics: '/ceramics',
  ceramicsBase: '/ceramics/base',
  utilFee: '/util-fee',
  exportCheck: '/export-check',
  translator: (id?: number | null) => id ? `/translator/${id}` : '/translator',
  nct: (id?: number | null) => id ? `/nct/${id}` : '/nct',
  login: '/login',
  register: '/register',
}

// Убранные страницы импортёра (ввод в оборот и передача клиенту — теперь в «Приёмке»): импортёра ведут туда, остальных — в список
// заказов (App).
export const isOldImporterPath = (pathname: string) => /^\/marking\/importer-(stock|handover)(\/\d+)?\/*$/.test(pathname)

// null — неизвестный адрес (приложение перенаправит на главную).
export function parseRoute(pathname: string): Route | null {
  const path = pathname.replace(/\/+$/, '') || '/'
  if (path === paths.home) return { page: 'home' }
  const estimate = /^\/estimates\/goods(?:\/(\d+))?$/.exec(path)
  if (estimate) return { page: 'goods', estimateId: estimate[1] ? Number(estimate[1]) : null }
  if (path === paths.glovesNew) return { page: 'gloves', batch: 'new' }
  const glovesBatch = /^\/gloves(?:\/(\d+))?$/.exec(path)
  if (glovesBatch) return { page: 'gloves', batch: glovesBatch[1] ? Number(glovesBatch[1]) : null }
  if (path === paths.products) return { page: 'products' }
  if (path === paths.nomenclature) return { page: 'nomenclature' }
  if (path === paths.trademarks) return { page: 'trademarks' }
  if (path === paths.decisions) return { page: 'decisions' }
  if (path === paths.employees) return { page: 'employees' }
  if (path === paths.agentLog) return { page: 'agentLog' }
  if (path === paths.userActions) return { page: 'userActions' }
  if (path === paths.documentsBase) return { page: 'documentsBase' }
  if (path === paths.dataUpdates) return { page: 'dataUpdates' }
  if (path === paths.markingRules) return { page: 'markingRules' }
  if (path === paths.acceptance()) return { page: 'acceptance' }
  if (path === paths.importerShipments()) return { page: 'importerShipments' }
  if (path === paths.markingWarehouse) return { page: 'markingWarehouse' }
  const deletedOrder = /^\/marking\/warehouse\/deleted\/(\d+)$/.exec(path)
  if (deletedOrder) return { page: 'markingDeleted', deletedId: Number(deletedOrder[1]) }
  if (isOldImporterPath(path)) return { page: 'marking', fileId: null }
  const markingFile = /^\/marking(?:\/(\d+))?$/.exec(path)
  if (markingFile) return { page: 'marking', fileId: markingFile[1] ? Number(markingFile[1]) : null }
  if (path === paths.ceramics) return { page: 'ceramics', tab: 'match' }
  if (path === paths.ceramicsBase) return { page: 'ceramics', tab: 'base' }
  if (path === paths.utilFee) return { page: 'utilFee' }
  if (path === paths.exportCheck) return { page: 'exportCheck' }
  const translatorDocument = /^\/translator(?:\/(\d+))?$/.exec(path)
  if (translatorDocument) return { page: 'translator', documentId: translatorDocument[1] ? Number(translatorDocument[1]) : null }
  const nctBatch = /^\/nct(?:\/(\d+))?$/.exec(path)
  if (nctBatch) return { page: 'nct', batchId: nctBatch[1] ? Number(nctBatch[1]) : null }
  if (path === paths.login) return { page: 'login' }
  if (path === paths.register) return { page: 'register' }
  return null
}

const navigateEvent = 'tradeflow-navigate'
// Перед уходом со страницы — navigate(), «Назад/Вперёд» браузера и выход (logout): preventDefault() отменяет уход
// (страница с несохранёнными правками сначала спрашивает), proceed — повторить то, что отменили.
export const beforeNavigateEvent = 'tradeflow-before-navigate'
// refresh — страницу, куда идут (она же может быть текущей), сразу прочитают заново: несохранённое должно дойти до сервера
// раньше, чем оттуда прочитают, — страница держит переход, пока не сохранит (как при выходе).
type LeaveRequest = { proceed: () => void; logout?: boolean; refresh?: true }
export type BeforeNavigate = CustomEvent<LeaveRequest>
type NavigateOptions = { replace?: boolean; search?: true; refresh?: true }

// Спросить страницу, можно ли уходить; false — уход отменён, страница сама вызовет proceed, когда будет можно.
export const mayLeave = (detail: LeaveRequest) => window.dispatchEvent(new CustomEvent(beforeNavigateEvent, { cancelable: true, detail }))

// Тот же путь — ничего (страницы, которые читают строку запроса только при открытии, её не теряют). search — путь
// сравнивается вместе со строкой запроса: смена одного ?id= или ?status= — тоже переход (страницы на useSearch).
// refresh — страница перечитывает данные, даже если адрес тот же (useRefresh, useRefreshKey): уведомление ведёт туда, где
// человек уже стоит, а данные на странице прежние.
export function navigate(path: string, options: NavigateOptions = {}) {
  const same = path === window.location.pathname + (options.search ? window.location.search : '')
  if (same && !options.refresh) return
  if (!mayLeave({ refresh: options.refresh, proceed: () => navigate(path, options) })) return
  if (options.replace) window.history.replaceState(null, '', path)
  else if (!same) window.history.pushState(null, '', path)
  if (options.refresh) refreshes++
  window.dispatchEvent(new Event(navigateEvent))
}

// Navigation API — только то, что нужно ниже: в lib.dom установленного TypeScript его ещё нет.
type NavigationApi = EventTarget & { traverseTo: (key: string) => { committed: Promise<unknown>; finished: Promise<unknown> } }
type TraverseEvent = Event & { navigationType: string; destination: { url: string; key: string; sameDocument: boolean } }

// «Назад/Вперёд» браузера на другую страницу сайта — тот же вопрос, что и в navigate(). Один слушатель на приложение;
// globalThis — потому что роутер импортируют и тесты без window.
// ponytail: в браузере без Navigation API «Назад/Вперёд» уходят без вопроса, а в Chrome не отменить второе «Назад» подряд
// без действия человека на странице (cancelable = false). Понадобится — возвращать адрес по popstate.
const navigation = (globalThis as { navigation?: NavigationApi }).navigation
navigation?.addEventListener('navigate', (event) => {
  const { navigationType, destination } = event as TraverseEvent
  if (navigationType !== 'traverse' || !event.cancelable || !destination.sameDocument) return
  if (new URL(destination.url).pathname === window.location.pathname) return
  const proceed = () => {
    const { committed, finished } = navigation.traverseTo(destination.key)
    // Переход не состоялся (прервал другой) — остаёмся, где есть.
    committed.catch(() => {})
    finished.catch(() => {})
  }
  if (!mayLeave({ proceed })) event.preventDefault()
})

function useLocationPart(read: () => string) {
  const [value, setValue] = useState(read)
  useEffect(() => {
    const sync = () => setValue(read())
    window.addEventListener('popstate', sync)
    window.addEventListener(navigateEvent, sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener(navigateEvent, sync)
    }
  }, [read])
  return value
}

const currentPath = () => window.location.pathname
const currentSearch = () => window.location.search
let refreshes = 0
const currentRefresh = () => String(refreshes)

// Растёт при navigate() с refresh. App ставит его ключом страницы заказа: она монтируется с нуля и перечитывает всё.
export function useRefreshKey() {
  return useLocationPart(currentRefresh)
}

// Страница, которая при navigate() с refresh остаётся открытой, перечитывает данные сама: reload — не при первом показе.
export function useRefresh(reload: () => void) {
  const key = useRefreshKey()
  const seen = useRef(key)
  const run = useRef(reload)
  run.current = reload
  useEffect(() => {
    if (seen.current === key) return
    seen.current = key
    run.current()
  }, [key])
}

// Текущий путь; меняется при navigate() и кнопках «назад/вперёд» браузера.
export function usePathname() {
  return useLocationPart(currentPath)
}

// Текущая строка запроса («?id=3&status=rejected» или «»); меняется по тем же событиям, что и путь.
export function useSearch() {
  return useLocationPart(currentSearch)
}

// Параметры строки запроса текущей страницы и их замена (пустое значение убирает параметр). Выбор на странице (список,
// вкладка, плашка, поиск, номер страницы) хранится в адресе и меняется через replaceState: он переживает обновление
// страницы, а «Назад» браузера не перебирает прежние значения.
// ponytail: адрес меняет navigate(), а он спрашивает страницу об уходе (mayLeave) — годится для списков; на странице с
// несохранёнными правками (заказ) смена параметра вызвала бы её вопрос — там понадобится замена адреса без mayLeave.
export function useQueryParams(): [URLSearchParams, (changes: Record<string, string>) => void] {
  const search = useSearch()
  return [new URLSearchParams(search), (changes) => {
    const query = new URLSearchParams(window.location.search)
    for (const [name, value] of Object.entries(changes)) {
      if (value) query.set(name, value)
      else query.delete(name)
    }
    const text = query.toString()
    navigate(window.location.pathname + (text ? `?${text}` : ''), { replace: true, search: true })
  }]
}

// Номер страницы списка из адреса (?page=): не число или меньше 1 — первая; pageParam — значение для адреса.
export const pageOf = (params: URLSearchParams) => Math.max(1, Math.floor(Number(params.get('page'))) || 1)
export const pageParam = (page: number) => page > 1 ? String(page) : ''

// Номер из адреса (?id=, ?importer=); нет или не число — null.
export const idOf = (params: URLSearchParams, name: string) => /^\d+$/.test(params.get(name) ?? '') ? Number(params.get(name)) : null
