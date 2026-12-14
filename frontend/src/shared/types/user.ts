export type Role = 'admin' | 'invoicer' | 'translator' | 'broker' | 'accountant' | 'importer' | 'moderator' | 'client' | 'cargo'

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
  cargo: 'Карго',
}

// Администратор управляет сотрудниками и справочниками и видит сметы всех сотрудников.
// Остальные работают в калькуляторах, а справочники только просматривают.
export const isAdmin = (user: User) => user.role === 'admin'

// Клиенту открыт только раздел «Маркировки»: свои заказы, отправка на модерацию импортеру.
export const onlyMarking = (user: User) => user.role === 'client'

// Карго открыты только «Передачи»: коды, которые ему отправили клиенты со склада, — принять, отклонить, скачать принятые.
export const onlyShipments = (user: User) => user.role === 'cargo'

// Раздел «Переводчик» — переводчикам и администратору (на сервере — requireTranslator).
export const canTranslate = (user: User) => user.role === 'admin' || user.role === 'translator'

// «Получение NTIN» — бухгалтерам и администратору (на сервере — requireNCT); настройки и справочники НКТ
// меняет только администратор.
export const canUseNCT = (user: User) => user.role === 'admin' || user.role === 'accountant'

// «Маркировки» — импортерам, модераторам, клиентам и администратору (на сервере — requireMarking). Импортеру, кроме
// маркировок, доступны только главная (чат справки) и «Коды ТН ВЭД»; модератору — всё, что инвойсеру; клиенту — только маркировки.
export const canMark = (user: User) => user.role === 'admin' || user.role === 'importer' || user.role === 'moderator' || user.role === 'client'

// Сметы — всем, кроме переводчика, бухгалтера, импортера, клиента и карго (на сервере — requireEstimates).
export const canEstimate = (user: User) => user.role !== 'translator' && user.role !== 'accountant' && user.role !== 'importer' && user.role !== 'client' && user.role !== 'cargo'

// Керамика — как сметы, но без брокера (на сервере — requireCeramics).
export const canCeramics = (user: User) => canEstimate(user) && user.role !== 'broker'

// Справочник товаров и база решений — всем, кроме переводчика, клиента и карго (на сервере — requireNotTranslator).
export const canSeeCodeBase = (user: User) => user.role !== 'translator' && user.role !== 'client' && user.role !== 'cargo'

// Утильсбор — всем, кроме импортера, клиента и карго (на сервере — белый список requireUser).
export const canUtilFee = (user: User) => user.role !== 'importer' && user.role !== 'client' && user.role !== 'cargo'

// Сверка с экспортной декларацией — всем, кроме бухгалтера, брокера, импортера, клиента и карго (на сервере — requireExportCheck).
export const canExportCheck = (user: User) => user.role !== 'accountant' && user.role !== 'broker' && user.role !== 'importer' && user.role !== 'client' && user.role !== 'cargo'
