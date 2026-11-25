import { SirParams } from '@/shared/types/goods'

// ТС по инвойсу: режим не задан, пустой или 'invoice' (как на сервере, parseSIRSettings).
export const invoiceMode = (sir: SirParams) => !sir.customsValueMode || sir.customsValueMode === 'invoice'

// «ВТО+ЕТТ» действует только по инвойсу. params.wto — выбор сотрудника: он сохраняется и в других режимах
// и снова действует после возврата «По инвойсу».
export const wtoActive = (sir: SirParams) => Boolean(sir.wto) && invoiceMode(sir)
