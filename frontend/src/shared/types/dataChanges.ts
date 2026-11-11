// Что изменилось при загрузке справочника (перечень РК, СУР, ТРОИС): счётчики и первые 500 записей.
// key — код ТН ВЭД или номер записи; old/new — описание записи до и после.
export type DataChange = { kind: 'added' | 'removed' | 'changed'; key: string; name?: string; old?: string; new?: string }
export type DataChanges = { added: number; removed: number; changed: number; list: DataChange[] }
