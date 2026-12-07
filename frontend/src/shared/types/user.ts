export type Role = 'admin' | 'invoicer' | 'translator' | 'broker' | 'accountant' | 'marker' | 'moderator'

export type User = { id: number; name: string; email: string; role: Role }

export const roleLabels: Record<Role, string> = {
  admin: 'Администратор',
  invoicer: 'Инвойсер',
  translator: 'Переводчик',
  broker: 'Брокер',
  accountant: 'Бухгалтер',
  marker: 'Маркировщик',
  moderator: 'Модератор',
}

// Администратор управляет сотрудниками и справочниками и видит сметы всех сотрудников.
// Остальные работают в калькуляторах, а справочники только просматривают.
export const isAdmin = (user: User) => user.role === 'admin'


// Раздел «Переводчик» — переводчикам и администратору (на сервере — requireTranslator).
export const canTranslate = (user: User) => user.role === 'admin' || user.role === 'translator'

// «Получение NTIN» — бухгалтерам и администратору (на сервере — requireNCT); настройки и справочники НКТ
// меняет только администратор.
export const canUseNCT = (user: User) => user.role === 'admin' || user.role === 'accountant'

// «Маркировки» — маркировщикам, модераторам и администратору (на сервере — requireMarking). Маркировщику, кроме
// маркировок, доступны только главная (чат справки) и «Коды ТН ВЭД»; модератору — всё, что инвойсеру.
export const canMark = (user: User) => user.role === 'admin' || user.role === 'marker' || user.role === 'moderator'

// Сметы — всем, кроме переводчика, бухгалтера и маркировщика (на сервере — requireEstimates).
export const canEstimate = (user: User) => user.role !== 'translator' && user.role !== 'accountant' && user.role !== 'marker'

// Керамика — как сметы, но без брокера (на сервере — requireCeramics).
export const canCeramics = (user: User) => canEstimate(user) && user.role !== 'broker'

// Справочник товаров и база решений — всем, кроме переводчика (на сервере — requireNotTranslator).
export const canSeeCodeBase = (user: User) => user.role !== 'translator'

// Утильсбор — всем, кроме маркировщика (на сервере — белый список requireUser).
export const canUtilFee = (user: User) => user.role !== 'marker'

// Сверка с экспортной декларацией — всем, кроме бухгалтера, брокера и маркировщика (на сервере — requireExportCheck).
export const canExportCheck = (user: User) => user.role !== 'accountant' && user.role !== 'broker' && user.role !== 'marker'
