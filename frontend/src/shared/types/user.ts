export type Role = 'admin' | 'invoicer' | 'translator' | 'broker' | 'accountant' | 'importer' | 'moderator' | 'client'

export type User = { id: number; name: string; email: string; role: Role }

export const roleLabels: Record<Role, string> = {
  admin: 'Администратор',
  invoicer: 'Инвойсер',
  translator: 'Переводчик',
  broker: 'Брокер',
  accountant: 'Бухгалтер',
  importer: 'Импортер',
  moderator: 'Модератор',
  client: 'Клиент',
}

// Администратор управляет сотрудниками и справочниками и видит сметы всех сотрудников.
// Остальные работают в калькуляторах, а справочники только просматривают.
export const isAdmin = (user: User) => user.role === 'admin'

// Клиенту открыт только раздел «Маркировки»: свои заказы, отправка на модерацию импортеру.
export const onlyMarking = (user: User) => user.role === 'client'

// Раздел «Переводчик» — переводчикам и администратору (на сервере — requireTranslator).
export const canTranslate = (user: User) => user.role === 'admin' || user.role === 'translator'

// «Получение NTIN» — бухгалтерам и администратору (на сервере — requireNCT); настройки и справочники НКТ
// меняет только администратор.
export const canUseNCT = (user: User) => user.role === 'admin' || user.role === 'accountant'

// «Маркировки» — импортерам, модераторам, клиентам и администратору (на сервере — requireMarking). Импортеру, кроме
// маркировок, доступны только главная (чат справки) и «Коды ТН ВЭД»; модератору — всё, что инвойсеру; клиенту — только маркировки.
export const canMark = (user: User) => user.role === 'admin' || user.role === 'importer' || user.role === 'moderator' || user.role === 'client'

// Сметы — всем, кроме переводчика, бухгалтера, импортера и клиента (на сервере — requireEstimates).
export const canEstimate = (user: User) => user.role !== 'translator' && user.role !== 'accountant' && user.role !== 'importer' && user.role !== 'client'

// Керамика — как сметы, но без брокера (на сервере — requireCeramics).
export const canCeramics = (user: User) => canEstimate(user) && user.role !== 'broker'

// Справочник товаров и база решений — всем, кроме переводчика и клиента (на сервере — requireNotTranslator).
export const canSeeCodeBase = (user: User) => user.role !== 'translator' && user.role !== 'client'

// Утильсбор — всем, кроме импортера и клиента (на сервере — белый список requireUser).
export const canUtilFee = (user: User) => user.role !== 'importer' && user.role !== 'client'

// Сверка с экспортной декларацией — всем, кроме бухгалтера, брокера, импортера и клиента (на сервере — requireExportCheck).
export const canExportCheck = (user: User) => user.role !== 'accountant' && user.role !== 'broker' && user.role !== 'importer' && user.role !== 'client'
