import { ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { canCeramics, canEstimate, canExportCheck, canMark, canSeeCodeBase, canTranslate, canUseNCT, canUtilFee, isAdmin, onlyMarking, onlyShipments, roleLabels, User } from '@/shared/types/user'
import { Link } from '@/shared/router/Link'
import { paths } from '@/shared/router/router'
import { useTodayRates } from '@/shared/api/todayRates'
import { RatesConverter } from './RatesConverter'
import { HintsPanel } from './HintsPanel'
import { BookIcon, ChevronDownIcon } from '../icons'
import { Menu, usePopover } from '../Popover/Popover'
import { SnowToggle } from '@/shared/xmas/SnowToggle'
import { xmasOn } from '@/shared/xmas/season'
import './AppHeader.css'

// home — главная, на неё ведут логотип и пункт «Главная».
type AppSection = 'home' | 'estimates' | 'products' | 'nomenclature' | 'trademarks' | 'decisions' | 'ceramics' | 'utilFee' | 'exportCheck' | 'employees' | 'agentLog' | 'userActions' | 'documentsBase' | 'dataUpdates' | 'translator' | 'nct' | 'marking' | 'markingStock' | 'markingShipments' | 'cargoStock' | 'cargoTransfers' | 'importerShipments' | 'importerStock' | 'importerHandover'
type Item = { value: AppSection; label: string; href: string; hint?: string }
type Group = { label: string; items: Item[] }

// Разделы меню по смыслу: всё для точного кода ТН ВЭД, разовые калькуляторы, администрирование.
const groups: Group[] = [
  { label: 'Коды ТН ВЭД', items: [
    { value: 'nomenclature', label: 'Номенклатура', href: paths.nomenclature, hint: 'Номенклатура ТН ВЭД ЕАЭС: ставки, перечень РК, антидемпинг' },
    { value: 'decisions', label: 'База решений', href: paths.decisions, hint: 'Проверенные решения «товар → код ТН ВЭД»' },
    { value: 'products', label: 'Справочник товаров', href: paths.products, hint: 'Товары компании с кодами и наименованиями' },
    { value: 'trademarks', label: 'ТРОИС', href: paths.trademarks, hint: 'Таможенный реестр объектов интеллектуальной собственности (товарные знаки)' },
  ] },
  { label: 'Инструменты', items: [
    { value: 'utilFee', label: 'Утильсбор', href: paths.utilFee, hint: 'Калькулятор утилизационного сбора' },
    { value: 'exportCheck', label: 'Сверка с экспортной декларацией', href: paths.exportCheck, hint: 'Сверка инвойса с экспортной декларацией КНР' },
    { value: 'ceramics', label: 'Керамика', href: paths.ceramics, hint: 'Наименование и цена керамики по марке и фото' },
    { value: 'translator', label: 'Переводчик', href: paths.translator(), hint: 'Перевод документов Word' },
    { value: 'nct', label: 'Получение NTIN', href: paths.nct(), hint: 'Карточки товаров в Национальном каталоге по инвойсу поставщика и их коды NTIN' },
    { value: 'marking', label: 'Маркировки', href: paths.marking(), hint: 'Excel поставщика → таблица для заказа маркировки на m-ark.asia' },
  ] },
  { label: 'Администрирование', items: [
    { value: 'employees', label: 'Сотрудники', href: paths.employees, hint: 'Учётные записи, роли и сметы сотрудников' },
    { value: 'agentLog', label: 'Журнал агента', href: paths.agentLog, hint: 'Подборы кодов ИИ-агентом у всех сотрудников' },
    { value: 'userActions', label: 'Журнал действий', href: paths.userActions, hint: 'Изменения, вход и выход сотрудников' },
    { value: 'documentsBase', label: 'База документов', href: paths.documentsBase, hint: 'Ответы «Документы для ввоза» по кодам и акты' },
    { value: 'dataUpdates', label: 'Обновление данных', href: paths.dataUpdates, hint: 'Номенклатура, перечень РК, антидемпинг, СУР, ТРОИС: даты, источники, загрузка' },
  ] },
]

// Сметы — не для переводчика и бухгалтера; справочник товаров и база решений — не для переводчика;
// разделы только для администратора.
const estimateSections: AppSection[] = ['estimates']
const codeBaseSections: AppSection[] = ['products', 'decisions']
const adminSections: AppSection[] = ['employees', 'agentLog', 'userActions', 'documentsBase', 'dataUpdates']

function initials(user: User) {
  const source = user.name?.trim() || user.email
  const parts = source.split(/[\s@._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?'
}


// Общая шапка всех страниц: логотип, «Главная», «Сметы», группы разделов (Коды ТН ВЭД, Инструменты, Администрирование),
// курс НБРК с конвертером валют и меню профиля (кто вошёл, Выйти). На узком экране меню переносится на вторую строку.
export function AppHeader({ user, section, onLogout }: { user: User; section: AppSection; onLogout: () => void }) {
  // Переводчику «Переводчик» — основная работа: ссылка в верхней строке, а не внутри «Инструментов».
  const translatorOnTop = user.role === 'translator' && canTranslate(user)
  // Импортеру «Маркировки» — основная работа: тоже ссылка в верхней строке; кроме неё — «Главная» и «Коды ТН ВЭД».
  // Импортеру рядом с «Маркировками» — «От карго» (передачи кодов от карго), «Ввод в оборот» и «Передача клиенту».
  // Клиенту — только «Маркировки» и «Склад», поставщику — только «Маркировки», карго — «От клиентов», «Склад» и «Импортёрам»: без «Главной», групп разделов и «Справочника».
  const markingOnTop = user.role === 'importer' || onlyMarking(user)
  const client = onlyMarking(user) || onlyShipments(user)
  const allowed = (item: Item) => (item.value !== 'marking' || (canMark(user) && !markingOnTop)) && (item.value !== 'utilFee' || canUtilFee(user)) && (canEstimate(user) || !estimateSections.includes(item.value)) && (canSeeCodeBase(user) || !codeBaseSections.includes(item.value)) && (item.value !== 'exportCheck' || canExportCheck(user)) && (item.value !== 'ceramics' || canCeramics(user)) && (item.value !== 'translator' || (canTranslate(user) && !translatorOnTop)) && (item.value !== 'nct' || canUseNCT(user)) && (!adminSections.includes(item.value) || isAdmin(user))
  const menus = client ? [] : groups.map((group) => ({ ...group, items: group.items.filter(allowed) })).filter((group) => group.items.length > 0)
  const headerRef = useRef<HTMLElement>(null)
  const [hintsOpen, setHintsOpen] = useState(false)
  const rates = useTodayRates()
  // Шапка в одну строку: если с « · страница» у активной группы всё не помещается («Справочник» и аватар
  // ушли бы на вторую строку), у группы остаётся только её название. Полная ширина пункта запоминается,
  // чтобы вернуть страницу, когда места станет достаточно.
  const [compact, setCompact] = useState(false)
  const fullWidth = useRef(0)
  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header) return
    const width = (el: Element) => el.getBoundingClientRect().width
    const measure = () => {
      const page = header.querySelector('.app-menu-current')
      const active = header.querySelector('.app-menu-button.active')
      if (page && active) fullWidth.current = width(active)
      // Свёрнут — добавляем, на сколько пункт станет шире со страницей (текст и промежуток перед ним).
      const extra = !page && active && fullWidth.current ? fullWidth.current - width(active) : 0
      const style = getComputedStyle(header)
      const items = [...header.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.offsetParent !== null)
      let need = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + (parseFloat(style.columnGap) || 0) * Math.max(0, items.length - 1)
      for (const el of items) {
        if (!el.classList.contains('app-header-nav')) { need += width(el); continue }
        // Меню растягивается на свободное место — считаем ширину его пунктов, а не его самого.
        const links = [...el.children]
        need += links.reduce((sum, link) => sum + width(link), 0) + (parseFloat(getComputedStyle(el).columnGap) || 0) * Math.max(0, links.length - 1)
      }
      // Запас 1px — без дрожания на дробных пикселях.
      setCompact(need + extra > header.clientWidth - 1)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    for (const el of header.children) observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // close — ссылка внутри выпадающего меню: пункт меню, после перехода меню закрывается.
  const link = (item: Item, close?: () => void) => <Link key={item.value} href={item.href} title={item.hint} role={close && 'menuitem'} onClick={close}
    className={[close && 'menu-item', item.value === section && 'active'].filter(Boolean).join(' ') || undefined} aria-current={item.value === section ? 'page' : undefined}>{item.label}</Link>

  return <header className="app-header" ref={headerRef}>
    <Link className="app-header-brand" href={paths.home} aria-label="TradeFlow — на главную">
      <img className="app-header-logo" src={xmasOn ? '/xmas/tradeflow-ny-hat.svg' : '/tradeflow-c.svg'} alt="" width="32" height="32" />
      <span className="app-header-name">TradeFlow</span>
    </Link>
    <nav className="app-header-nav" aria-label="Разделы">
      {!client && link({ value: 'home', label: 'Главная', href: paths.home })}
      {canEstimate(user) && link({ value: 'estimates', label: 'Сметы', href: paths.goods() })}
      {translatorOnTop && link({ value: 'translator', label: 'Переводчик', href: paths.translator() })}
      {markingOnTop && link({ value: 'marking', label: 'Маркировки', href: paths.marking() })}
      {user.role === 'client' && link({ value: 'markingStock', label: 'Склад', href: paths.markingStock })}
      {user.role === 'importer' && link({ value: 'importerShipments', label: 'От логистики', href: paths.importerShipments() })}
      {user.role === 'importer' && link({ value: 'importerStock', label: 'Ввод в оборот', href: paths.importerStock })}
      {user.role === 'importer' && link({ value: 'importerHandover', label: 'Передача клиенту', href: paths.importerHandover })}
      {onlyShipments(user) && link({ value: 'markingShipments', label: 'От клиентов', href: paths.markingShipments })}
      {onlyShipments(user) && link({ value: 'cargoStock', label: 'Склад', href: paths.cargoStock })}
      {onlyShipments(user) && link({ value: 'cargoTransfers', label: 'Импортёрам', href: paths.cargoTransfers() })}
      {menus.map((menu) => {
        // Открыта страница из группы — группа подсвечена, а рядом с её названием видно, какая именно страница.
        const current = menu.items.find((item) => item.value === section)
        return <HeaderMenu key={menu.label} className={current ? 'app-menu-button active' : 'app-menu-button'}
          button={<>{menu.label}{current && !compact && <span className="app-menu-current"> · {current.label}</span>}<ChevronDownIcon size={14} /></>}>
          {(close) => menu.items.map((item) => link(item, close))}
        </HeaderMenu>
      })}
    </nav>
    {rates && rates.length > 0 && <RatesConverter rates={rates} />}
    <SnowToggle />
    {!client && <button type="button" className="secondary app-header-hints" onClick={() => setHintsOpen(true)} aria-haspopup="dialog" title="Подсказки для сотрудников"><BookIcon />Справочник</button>}
    {hintsOpen && <HintsPanel canEdit={isAdmin(user)} onClose={() => setHintsOpen(false)} />}
    <HeaderMenu className="app-header-avatar" align="end" title={user.name || user.email} label={`Профиль: ${user.name || user.email}`} button={initials(user)}>
      {(close) => <>
        <div className="app-header-who">
          {user.name && <b>{user.name}</b>}
          <span>{user.email}</span>
          <small>{roleLabels[user.role] ?? ''}</small>
        </div>
        <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); onLogout() }}>Выйти</button>
      </>}
    </HeaderMenu>
  </header>
}

type HeaderMenuProps = { className: string; button: ReactNode; align?: 'start' | 'end'; title?: string; label?: string; children: (close: () => void) => ReactNode }

// Выпадающее меню шапки: кнопка и меню под ней. Щелчок мимо и Esc закрывают (фокус — обратно на кнопку).
function HeaderMenu({ className, button, align, title, label, children }: HeaderMenuProps) {
  const menu = usePopover()
  return <>
    <button ref={menu.anchor} type="button" className={menu.open ? `${className} open` : className} title={title} aria-label={label}
      aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}>{button}</button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align={align} className="app-menu-pop">{children(menu.close)}</Menu>
  </>
}
