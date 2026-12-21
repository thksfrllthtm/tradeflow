export type Role = 'admin' | 'invoicer' | 'translator' | 'broker' | 'accountant' | 'importer' | 'moderator' | 'client' | 'cargo' | 'supplier'

// Разделы, которые администратор может добавить или закрыть сотруднику поверх роли.
export type Section = 'estimates' | 'util_fee' | 'ceramics' | 'export_check' | 'translator' | 'nct'

// Отличия доступа от роли: true — раздел добавлен, false — закрыт; нет ключа — как у роли.
export type SectionAccess = Partial<Record<Section, boolean>>

export type User = { id: number; name: string; email: string; role: Role; access?: SectionAccess | null }

export const sectionLabels: Record<Section, string> = {
  estimates: 'Сметы',
  util_fee: 'Утильсбор',
  ceramics: 'Керамика',
  export_check: 'Сверка с экспортной декларацией',
  translator: 'Переводчик',
  nct: 'Получение NTIN',
}

// Роли без доступа к разделу по умолчанию (сервер считает так же).
const closedByRole: Record<Section, Role[]> = {
  estimates: ['translator', 'accountant', 'importer', 'client', 'cargo', 'supplier'],
  util_fee: ['importer', 'client', 'cargo', 'supplier'],
  ceramics: ['translator', 'accountant', 'broker', 'importer', 'client', 'cargo', 'supplier'],
  export_check: ['accountant', 'broker', 'importer', 'client', 'cargo', 'supplier'],
  translator: ['invoicer', 'broker', 'accountant', 'importer', 'moderator', 'client', 'cargo', 'supplier'],
  nct: ['invoicer', 'translator', 'broker', 'importer', 'moderator', 'client', 'cargo', 'supplier'],
}

// Базовый доступ роли к разделу — без записей администратора.
export const roleOpens = (role: Role, section: Section) => !closedByRole[section].includes(role)

// Администратору, клиенту, логистике (cargo) и поставщику доступ поверх роли не меняется: администратору открыто всё, остальным — только по роли.
export const canChangeAccess = (role: Role) => role !== 'admin' && role !== 'client' && role !== 'cargo' && role !== 'supplier'

// Открыт ли раздел с учётом роли и записей администратора (на сервере — та же проверка).
export const sectionOpen = (role: Role, access: SectionAccess | null | undefined, section: Section) => {
  if (role === 'admin') return true
  const own = canChangeAccess(role) ? access?.[section] : undefined
  return own ?? roleOpens(role, section)
}

const opens = (section: Section) => (user: User) => sectionOpen(user.role, user.access, section)

export const roleLabels: Record<Role, string> = {
  admin: 'Администратор',
  invoicer: 'Инвойсер',
  translator: 'Переводчик',
  broker: 'Брокер',
  accountant: 'Бухгалтер',
  importer: 'Импортёр',
  moderator: 'Модератор',
  client: 'Клиент',
  cargo: 'Логистика',
  supplier: 'Поставщик',
}

// Администратор управляет сотрудниками и справочниками и видит сметы всех сотрудников.
// Остальные работают в калькуляторах, а справочники только просматривают.
export const isAdmin = (user: User) => user.role === 'admin'

// Клиенту и поставщику открыт только раздел «Маркировки» (клиенту — ещё «Приёмка», canAccept): свои заказы, отправка на модерацию импортеру; заказ они ведут
// одинаково: коды строк отправляют логистике со страницы заказа.
export const onlyMarking = (user: User) => user.role === 'client' || user.role === 'supplier'

// Логистике (cargo) открыты только «Маркировки» (заказы с её строками — только просмотр, приёмка кодов во вкладке
// «Передачи» и отправка принятых импортёру) и «Приёмка» — все её накладные.
export const onlyShipments = (user: User) => user.role === 'cargo'

// «Приёмка» по адресу /marking/acceptance: логисту — накладные от клиентов, клиенту — от импортёра (у импортёра — своя).
export const canAccept = (user: User) => user.role === 'cargo' || user.role === 'client'

// Шесть разделов ниже открываются по роли, а администратор может добавить или закрыть их сотруднику (sectionOpen).

// Раздел «Переводчик» — по роли переводчикам и администратору (на сервере — requireTranslator).
export const canTranslate = opens('translator')

// «Получение NTIN» — по роли бухгалтерам и администратору (на сервере — requireNCT); настройки и справочники НКТ
// меняет только администратор.
export const canUseNCT = opens('nct')

// «Маркировки» — импортерам, модераторам, клиентам, поставщикам и администратору (на сервере — requireMarking). Импортеру, кроме
// маркировок, доступны только главная (чат справки) и «Коды ТН ВЭД»; модератору — всё, что инвойсеру; клиенту и поставщику — только маркировки.
export const canMark = (user: User) => user.role === 'admin' || user.role === 'importer' || user.role === 'moderator' || onlyMarking(user)

// «Правила маркировок» — импортёру и администратору: правило общее на все заказы (на сервере — requireRoles у /api/marking/rules).
export const canMarkingRules = (user: User) => isAdmin(user) || user.role === 'importer'

// Сметы — по роли всем, кроме переводчика, бухгалтера, импортера, клиента, логистики и поставщика (на сервере — requireEstimates).
export const canEstimate = opens('estimates')

// Керамика — по роли как сметы, но без брокера (на сервере — requireCeramics); выданные сметы керамику не открывают.
export const canCeramics = opens('ceramics')

// Справочник товаров и база решений — всем, кроме переводчика, клиента, логистики и поставщика (на сервере — requireNotTranslator).
export const canSeeCodeBase = (user: User) => user.role !== 'translator' && user.role !== 'client' && user.role !== 'cargo' && user.role !== 'supplier'

// Утильсбор — по роли всем, кроме импортера, клиента, логистики и поставщика (на сервере — белый список requireUser).
export const canUtilFee = opens('util_fee')

// Сверка с экспортной декларацией — по роли всем, кроме бухгалтера, брокера, импортера, клиента, логистики и поставщика (на сервере — requireExportCheck).
export const canExportCheck = opens('export_check')
