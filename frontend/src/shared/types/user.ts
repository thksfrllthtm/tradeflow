export type Role = 'admin' | 'invoicer' | 'translator' | 'broker' | 'accountant'

export type User = { id: number; name: string; email: string; role: Role }

export const roleLabels: Record<Role, string> = {
  admin: 'Администратор',
  invoicer: 'Инвойсер',
  translator: 'Переводчик',
  broker: 'Брокер',
  accountant: 'Бухгалтер',
}

// Администратор управляет сотрудниками и справочниками и видит сметы всех сотрудников.
// Остальные работают в калькуляторах, а справочники только просматривают.
export const isAdmin = (user: User) => user.role === 'admin'


// Раздел «Переводчик» — переводчикам, брокерам и администратору (на сервере — requireTranslator).
export const canTranslate = (user: User) => user.role === 'admin' || user.role === 'translator' || user.role === 'broker'

// «Получение NTIN» — бухгалтерам и администратору (на сервере — requireNCT); настройки и справочники НКТ
// меняет только администратор.
export const canUseNCT = (user: User) => user.role === 'admin' || user.role === 'accountant'

// Сметы, справочник товаров, база решений и керамика — всем, кроме переводчика
// (на сервере — requireNotTranslator).
export const canEstimate = (user: User) => user.role !== 'translator'
