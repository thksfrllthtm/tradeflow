import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { authApi } from '@/features/auth/authApi'
import { canCeramics, canEstimate, canExportCheck, canMark, canSeeCodeBase, canTranslate, canUseNCT, canUtilFee, isAdmin, noSections, onlyMarking, onlyShipments, User } from '@/shared/types/user'
import { LoginPage } from '@/features/auth/LoginPage'
import { RegisterPage } from '@/features/auth/RegisterPage'
import { NomenclaturePage } from '@/features/directories/nomenclature/NomenclaturePage'
import { TrademarksPage } from '@/features/directories/trademarks/TrademarksPage'
import { ProductDirectoryPage } from '@/features/directories/products/ProductDirectoryPage'
import { GoodsEstimatesPage } from '@/features/goods/GoodsEstimatesPage'
import { EmployeesPage } from '@/features/employees/EmployeesPage'
import { AgentLogPage } from '@/features/agentLog/AgentLogPage'
import { UserActionsPage } from '@/features/userActions/UserActionsPage'
import { DocumentsBasePage } from '@/features/documentsBase/DocumentsBasePage'
import { DataUpdatesPage } from '@/features/dataUpdates/DataUpdatesPage'
import { MarkingRulesPage } from '@/features/markingRules/MarkingRulesPage'
import { MarkingPage } from '@/features/marking/MarkingPage'
import { MarkingListPage } from '@/features/marking/MarkingListPage'
import { MarkingShipmentsPage } from '@/features/marking/MarkingShipmentsPage'
import { StockFilePage } from '@/features/marking/stock/StockFilePage'
import { StockPage } from '@/features/marking/stock/StockPage'
import { CargoTransfersPage, ImporterShipmentsPage, TransfersPage } from '@/features/marking/stock/TransfersPage'
import { stockSelection } from '@/features/marking/stock/stockSelection'
import { cargoSide, circulateSide, handoverSide } from '@/features/marking/stock/stockSide'
import { CeramicsPage } from '@/features/ceramics/CeramicsPage'
import { DecisionsPage } from '@/features/decisions/DecisionsPage'
import { HomePage } from '@/features/home/HomePage'
import { UtilFeePage } from '@/features/utilFee/UtilFeePage'
import { ExportCheckPage } from '@/features/exportCheck/ExportCheckPage'
import { TranslatorPage } from '@/features/translator/TranslatorPage'
import { TranslatorDocumentPage } from '@/features/translator/TranslatorDocumentPage'
import { NctPage } from '@/features/nct/NctPage'
import { NctBatchPage } from '@/features/nct/NctBatchPage'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { EmptyState } from '@/shared/components/EmptyState/EmptyState'
import { navigate, parseRoute, paths, usePathname } from '@/shared/router/router'

const estimatePages: string[] = ['goods']
const codeBasePages: string[] = ['products', 'decisions']
// «Склад» клиента: склад, файл склада и история передач.
const stockPages: string[] = ['markingStock', 'markingStockTransfers']
// Карго: передачи от клиентов, его склад (и файл склада) и история передач импортёрам.
const cargoPages: string[] = ['markingShipments', 'cargoStock', 'cargoTransfers']
// Импортёр: передачи от карго, ввод в оборот и передача клиенту (и файлы обеих страниц).
const importerPages: string[] = ['importerShipments', 'importerStock', 'importerHandover']
// Витрина иконок — только в разработке: в рабочей сборке import.meta.env.DEV = false, модуль вырезается.
const DevIconsPage = import.meta.env.DEV ? lazy(() => import('@/dev/IconsPage')) : null
// Витрина общих компонентов (/dev/ui) — тоже только в разработке.
const DevUiPage = import.meta.env.DEV ? lazy(() => import('@/dev/UiPage')) : null

// Адрес возврата после входа — только путь внутри сервиса: с одного «/», не «//host» и не «/\host» (браузер читает их
// как другой сайт); иначе null — после входа стартовая страница. Строка запроса остаётся строкой запроса этого пути.
export const internalPath = (path: string) => /^\/(?![/\\])/.test(path) ? path : null

export function App() {
  const [user, setUser] = useState<User | null>(null)
  const [checkingSession, setCheckingSession] = useState(true)
  const [sessionNotice, setSessionNotice] = useState('')
  const pathname = usePathname()
  const route = parseRoute(pathname)
  const devIcons = DevIconsPage !== null && pathname === '/dev/icons'
  const devUi = DevUiPage !== null && pathname === '/dev/ui'
  // Куда вернуться после входа, если страницу открыли без сессии.
  const returnTo = useRef<string | null>(null)
  const authPage = route?.page === 'login' || route?.page === 'register'
  // Сотрудники и журнал агента — только администратору, «Переводчик» — переводчику и администратору, сметы,
  // справочник товаров, база решений и керамика — не переводчику, «Маркировки» — импортеру, модератору, клиенту и администратору,
  // утильсбор — не импортеру; остальных на главную. Клиенту — только «Маркировки» и «Склад», его стартовая страница — список
  // заказов; карго — только «От клиентов» (его стартовая страница), «Склад» и «Импортёрам»; «От карго», «Ввод в оборот» и «Передача клиенту» — только импортеру.
  const adminPages: string[] = ['employees', 'agentLog', 'userActions', 'documentsBase', 'dataUpdates', 'markingRules']
  const knownRoute = route !== null && !(user !== null && (onlyMarking(user) && route.page !== 'marking' && !stockPages.includes(route.page) || stockPages.includes(route.page) && !onlyMarking(user) || onlyShipments(user) !== cargoPages.includes(route.page) || importerPages.includes(route.page) && user.role !== 'importer' || adminPages.includes(route.page) && !isAdmin(user) || route.page === 'marking' && !canMark(user) || route.page === 'utilFee' && !canUtilFee(user) || route.page === 'translator' && !canTranslate(user) || route.page === 'nct' && !canUseNCT(user) || estimatePages.includes(route.page) && !canEstimate(user) || codeBasePages.includes(route.page) && !canSeeCodeBase(user) || route.page === 'exportCheck' && !canExportCheck(user) || route.page === 'ceramics' && !canCeramics(user)))

  useEffect(() => {
    const onSessionExpired = () => {
      sessionStorage.removeItem('tradeflow.authenticated')
      // Выбор кодов на складе живёт в памяти вкладки — следующему, кто войдёт, он не достаётся.
      stockSelection.reset()
      setUser(null)
      setSessionNotice('Сессия завершена. Войдите снова')
    }
    window.addEventListener('tradeflow-session-expired', onSessionExpired)
    const hadSession = sessionStorage.getItem('tradeflow.authenticated') === '1'
    authApi.me().then((currentUser) => {
      setUser(currentUser)
      sessionStorage.setItem('tradeflow.authenticated', '1')
    }).catch((reason) => {
      setUser(null)
      const status = (reason as Error & { status?: number }).status
      if (status === 401 && hadSession) setSessionNotice('Сессия завершена. Войдите снова')
    }).finally(() => setCheckingSession(false))
    return () => window.removeEventListener('tradeflow-session-expired', onSessionExpired)
  }, [])

  const startPage = user === null ? paths.home : onlyMarking(user) ? paths.marking() : onlyShipments(user) ? paths.markingShipments : paths.home

  // Перенаправления: неизвестный адрес → главная (клиенту — список маркировок, карго — передачи); без входа → /login; после входа — обратно.
  useEffect(() => {
    if (checkingSession || devIcons || devUi) return
    if (!user && !authPage) {
      if (knownRoute) returnTo.current = internalPath(window.location.pathname + window.location.search)
      navigate(paths.login, { replace: true })
    } else if (user && (authPage || !knownRoute)) {
      navigate(returnTo.current ?? startPage, { replace: true })
      returnTo.current = null
    }
  }, [checkingSession, devIcons, devUi, user, authPage, knownRoute, pathname, startPage])

  function login(currentUser: User) {
    sessionStorage.setItem('tradeflow.authenticated', '1')
    setSessionNotice('')
    setUser(currentUser)
  }

  async function logout() {
    sessionStorage.removeItem('tradeflow.authenticated')
    try { await authApi.logout() } catch { /* сессия уже недействительна — всё равно выходим */ }
    stockSelection.reset()
    setUser(null)
  }

  if (devIcons && DevIconsPage) return <Suspense fallback={null}><DevIconsPage /></Suspense>
  if (devUi && DevUiPage) return <Suspense fallback={null}><DevUiPage /></Suspense>
  if (checkingSession) return <main className="centered"><p>Проверяем вход…</p></main>
  if (!user) return route?.page === 'register'
    ? <RegisterPage onLogin={login} onLoginMode={() => { setSessionNotice(''); navigate(paths.login) }} />
    : <LoginPage notice={sessionNotice} onLogin={login} onRegister={() => { setSessionNotice(''); navigate(paths.register) }} />
  // Поставщику разделы пока не открыты: на любом адресе — шапка (выход в меню профиля) и одна строка, без запросов к разделам.
  if (noSections(user)) return <main className="app-shell directory-shell">
    <AppHeader user={user} section="home" onLogout={() => void logout()} />
    <section className="directory-page"><EmptyState title="Разделы для поставщика пока не открыты" /></section>
  </main>
  if (!route || authPage || !knownRoute) return null

  switch (route.page) {
    case 'home': return <HomePage user={user} onLogout={() => void logout()} />
    case 'nomenclature': return <NomenclaturePage user={user} onLogout={() => void logout()} />
    case 'trademarks': return <TrademarksPage user={user} onLogout={() => void logout()} />
    case 'products': return <ProductDirectoryPage user={user} onLogout={() => void logout()} />
    case 'goods': return <GoodsEstimatesPage user={user} estimateId={route.estimateId} onLogout={() => void logout()} />
    case 'employees': return isAdmin(user) ? <EmployeesPage user={user} onLogout={() => void logout()} /> : null
    case 'agentLog': return isAdmin(user) ? <AgentLogPage user={user} onLogout={() => void logout()} /> : null
    case 'userActions': return isAdmin(user) ? <UserActionsPage user={user} onLogout={() => void logout()} /> : null
    case 'documentsBase': return isAdmin(user) ? <DocumentsBasePage user={user} onLogout={() => void logout()} /> : null
    case 'dataUpdates': return isAdmin(user) ? <DataUpdatesPage user={user} onLogout={() => void logout()} /> : null
    case 'markingRules': return isAdmin(user) ? <MarkingRulesPage user={user} onLogout={() => void logout()} /> : null
    case 'marking': return !canMark(user) ? null : route.fileId
      ? <MarkingPage key={route.fileId} user={user} fileId={route.fileId} onLogout={() => void logout()} />
      : <MarkingListPage user={user} onLogout={() => void logout()} />
    case 'markingStock': return !onlyMarking(user) ? null : route.fileId
      ? <StockFilePage key={route.fileId} user={user} fileId={route.fileId} onLogout={() => void logout()} />
      : <StockPage user={user} onLogout={() => void logout()} />
    case 'markingStockTransfers': return !onlyMarking(user) ? null : <TransfersPage user={user} onLogout={() => void logout()} />
    case 'markingShipments': return !onlyShipments(user) ? null : <MarkingShipmentsPage user={user} onLogout={() => void logout()} />
    case 'cargoStock': return !onlyShipments(user) ? null : route.fileId
      ? <StockFilePage key={route.fileId} side={cargoSide} user={user} fileId={route.fileId} onLogout={() => void logout()} />
      : <StockPage side={cargoSide} user={user} onLogout={() => void logout()} />
    case 'cargoTransfers': return !onlyShipments(user) ? null : <CargoTransfersPage user={user} onLogout={() => void logout()} />
    case 'importerShipments': return user.role !== 'importer' ? null : <ImporterShipmentsPage user={user} onLogout={() => void logout()} />
    // Две страницы импортёра — одни и те же компоненты: key, чтобы при переходе между ними страница начиналась заново.
    case 'importerStock':
    case 'importerHandover': {
      if (user.role !== 'importer') return null
      const side = route.page === 'importerStock' ? circulateSide : handoverSide
      return route.fileId
        ? <StockFilePage key={`${route.page}-${route.fileId}`} side={side} user={user} fileId={route.fileId} onLogout={() => void logout()} />
        : <StockPage key={route.page} side={side} user={user} onLogout={() => void logout()} />
    }
    case 'decisions': return <DecisionsPage user={user} onLogout={() => void logout()} />
    case 'ceramics': return !canCeramics(user) ? null : <CeramicsPage user={user} tab={route.tab} onLogout={() => void logout()} />
    case 'utilFee': return !canUtilFee(user) ? null : <UtilFeePage user={user} onLogout={() => void logout()} />
    case 'exportCheck': return !canExportCheck(user) ? null : <ExportCheckPage user={user} onLogout={() => void logout()} />
    case 'translator': return !canTranslate(user) ? null : route.documentId
      ? <TranslatorDocumentPage key={route.documentId} user={user} documentId={route.documentId} onLogout={() => void logout()} />
      : <TranslatorPage user={user} onLogout={() => void logout()} />
    case 'nct': return !canUseNCT(user) ? null : route.batchId
      ? <NctBatchPage key={route.batchId} user={user} batchId={route.batchId} onLogout={() => void logout()} />
      : <NctPage user={user} onLogout={() => void logout()} />
  }
}
