import { useEffect, useState } from 'react'

// Адреса страниц приложения. Обычные пути (без #): Vite отдаёт index.html на любой путь,
// поэтому прямые ссылки и обновление страницы работают.
//   /                        — главная: быстрые действия и последние сметы
//   /estimates/goods[/id]    — сметы товаров (без номера — начальный экран новой сметы)
//   /directory/products      — справочник товаров
//   /directory/nomenclature  — полная номенклатура ТН ВЭД ЕАЭС (выгрузка TWS.BY)
//   /directory/trademarks    — ТРОИС: таможенный реестр объектов интеллектуальной собственности КГД
//   /decisions               — база решений «товар из инвойса → код ТН ВЭД»
//   /employees               — сотрудники и роли (только администратор)
//   /agent-log               — журнал агента ТН ВЭД: подборы всех сотрудников и теневая модель (только администратор)
//   /user-actions            — журнал действий сотрудников: изменения, вход и выход (только администратор)
//   /documents-base         — база документов: ответы «Документы для ввоза» по кодам, справки и акты (только администратор)
//   /data-updates            — обновление данных: номенклатура, перечень РК, антидемпинг, СУР, ТРОИС (только администратор)
//   /marking[/id]            — маркировки: Excel поставщика → таблица для m-ark.asia: файлы или файл (клиенту свои, администратору все)
//   /marking/acceptance      — «Приёмка» логиста (накладные от клиентов) и клиента (от импортёра); ?id= — подробности, ?status= — вкладка (только логист и клиент)
//   /marking/importer-shipments — «Приёмка» импортёра: накладные от логистики; ?id= — подробности, ?status= — вкладка (только импортёр)
//   /marking/importer-stock[/id] — ввод в оборот кодов, принятых импортёром от логистики: файлы или файл (только импортёр)
//   /marking/importer-handover[/id] — передача введённых в оборот кодов клиенту заказа: файлы или файл (только импортёр)
//   /ceramics[/base]         — подбор наименования и цены керамики (отдельно от смет)
//   /util-fee                — калькулятор утильсбора
//   /export-check            — сверка инвойса с экспортной декларацией КНР
//   /translator[/id]         — перевод Word-документов: список или документ
//   /nct[/id]                — получение NTIN: карточки товаров в НКТ по инвойсу: партии или партия (администратор и бухгалтер)
//   /login, /register        — вход и регистрация
type Route =
  | { page: 'home' }
  | { page: 'goods'; estimateId: number | null }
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
  | { page: 'importerStock'; fileId: number | null }
  | { page: 'importerHandover'; fileId: number | null }
  | { page: 'ceramics'; tab: 'match' | 'base' }
  | { page: 'utilFee' }
  | { page: 'exportCheck' }
  | { page: 'translator'; documentId: number | null }
  | { page: 'nct'; batchId: number | null }
  | { page: 'login' }
  | { page: 'register' }

type TransfersQuery = { id?: number; status?: 'sent' | 'rejected' | 'accepted' }

// Адрес «Приёмки» со строкой запроса: ?id= — открыта эта накладная, ?status= — вкладка.
function transfersPath(path: string, { id, status }: TransfersQuery) {
  const query = new URLSearchParams()
  if (id) query.set('id', String(id))
  if (status) query.set('status', status)
  const text = query.toString()
  return text ? `${path}?${text}` : path
}

export const paths = {
  home: '/',
  goods: (id?: number | null) => id ? `/estimates/goods/${id}` : '/estimates/goods',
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
  importerStock: '/marking/importer-stock',
  importerStockFile: (id: number) => `/marking/importer-stock/${id}`,
  importerHandover: '/marking/importer-handover',
  importerHandoverFile: (id: number) => `/marking/importer-handover/${id}`,
  ceramics: '/ceramics',
  ceramicsBase: '/ceramics/base',
  utilFee: '/util-fee',
  exportCheck: '/export-check',
  translator: (id?: number | null) => id ? `/translator/${id}` : '/translator',
  nct: (id?: number | null) => id ? `/nct/${id}` : '/nct',
  login: '/login',
  register: '/register',
}

// null — неизвестный адрес (приложение перенаправит на главную).
export function parseRoute(pathname: string): Route | null {
  const path = pathname.replace(/\/+$/, '') || '/'
  if (path === paths.home) return { page: 'home' }
  const estimate = /^\/estimates\/goods(?:\/(\d+))?$/.exec(path)
  if (estimate) return { page: 'goods', estimateId: estimate[1] ? Number(estimate[1]) : null }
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
  const importerFile = /^\/marking\/importer-(stock|handover)(?:\/(\d+))?$/.exec(path)
  if (importerFile) return { page: importerFile[1] === 'stock' ? 'importerStock' : 'importerHandover', fileId: importerFile[2] ? Number(importerFile[2]) : null }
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
type LeaveRequest = { proceed: () => void; logout?: boolean }
export type BeforeNavigate = CustomEvent<LeaveRequest>
type NavigateOptions = { replace?: boolean; search?: true }

// Спросить страницу, можно ли уходить; false — уход отменён, страница сама вызовет proceed, когда будет можно.
export const mayLeave = (detail: LeaveRequest) => window.dispatchEvent(new CustomEvent(beforeNavigateEvent, { cancelable: true, detail }))

// Тот же путь — ничего (страницы, которые читают строку запроса только при открытии, её не теряют). search — путь
// сравнивается вместе со строкой запроса: смена одного ?id= или ?status= — тоже переход (страницы на useSearch).
export function navigate(path: string, options: NavigateOptions = {}) {
  if (path === window.location.pathname + (options.search ? window.location.search : '')) return
  if (!mayLeave({ proceed: () => navigate(path, options) })) return
  if (options.replace) window.history.replaceState(null, '', path)
  else window.history.pushState(null, '', path)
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

// Текущий путь; меняется при navigate() и кнопках «назад/вперёд» браузера.
export function usePathname() {
  return useLocationPart(currentPath)
}

// Текущая строка запроса («?id=3&status=rejected» или «»); меняется по тем же событиям, что и путь.
export function useSearch() {
  return useLocationPart(currentSearch)
}
