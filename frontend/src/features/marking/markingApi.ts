import { request } from '@/shared/api/client'

// Ячейка результата: source — что было в файле; status: ok — подошло как есть, fixed — исправил словарь,
// прошлое решение человека или пересчёт, ai — решил ИИ (by — модели), ask — нужен человек (options — варианты,
// сначала вероятные; note — в чём вопрос).
export type MarkingStatus = 'ok' | 'fixed' | 'ai' | 'ask'
// reason — причина вопроса (ask) с сервера или пересчёта: 'boxes' — коробок × пар ≠ итого / итого не делится на коробки,
// 'sizes' — размеры не сходятся с итого; нет — не размечена. was — значение до замены ИИ по фото («Оценить по фото»);
// пусто или нет — ИИ не заменял; правка человека его убирает (applyEdit).
export type MarkingCell = { source: string; value: string; status: MarkingStatus; by?: string; options?: string[]; note?: string; reason?: string; was?: string; from?: string }
export type MarkingRow = { sourceRow: number; cells: Record<string, MarkingCell> }
// options — только у полей-списков (значения выпадающего списка m-ark.asia); rule — поле правила маркировок (документ,
// производитель, КП ВЭД, ТН ВЭД, GPC): считает сервер, на сайт не копируется.
export type MarkingField = { key: string; title: string; options?: string[]; rule?: boolean }
export type MarkingAI = { used: string[]; error: string }
export type MarkingResult = { fileName: string; sheets: string[]; sheet: string; fields: MarkingField[]; rows: MarkingRow[]; ai: MarkingAI }
// Замечание проверки: rows — номера строк файла (sourceRow), field — ключ поля, suggestion — значение из списка сайта
// (если ИИ уверен), byPhoto — предложено по фото. checked — сколько разных сочетаний проверено.
export type MarkingRemark = { rows: number[]; field: string; text: string; suggestion?: string; byPhoto?: boolean }
export type MarkingCheck = { remarks: MarkingRemark[]; checked: number; ai: MarkingAI }
// Файл на сервере: таблица (ai — итог ИИ при разборе, при повторном открытии пустой), последняя проверка (null — не
// проверяли; remarks — только неразобранные), когда выгрузили, хранится ли исходный Excel (без него лист не сменить),
// sent — заказ отправлен на модерацию (клиенту-владельцу — только чтение, пока импортер не вернёт); createdBy — id
// владельца (null — нет); returnedAt — когда вернули на доработку (null — не возвращали или отправлен снова).
export type MarkingFile = MarkingResult & {
  id: number
  check: MarkingCheck | null
  exportedAt: string | null
  hasSource: boolean
  // Кнопка «Оценить по фото»: оценка включена и модель настроена (старый сервер не присылает — true).
  photoKinds: boolean
  sent: boolean
  createdBy: number | null
  returnedAt: string | null
  createdByName: string
  createdAt: string
}
// Строка списка файлов (заказ): rows — строк, ready — строк без вопросов, ask — ячеек
// с вопросом, checked — проверку запускали, checkedRows — строк проверено программой, remarks — неразобранных замечаний;
// sent, processing, received — строк отправлено на модерацию, на обработке системой, с полученными маркировками;
// createdBy — id владельца (null — нет); returnedAt — когда вернули на доработку (null — не возвращали или отправлен снова).
export type MarkingFileSummary = {
  id: number
  name: string
  sheet: string
  rows: number
  ready: number
  ask: number
  checked: boolean
  remarks: number
  checkedRows: number
  sent: number
  processing: number
  received: number
  exportedAt: string | null
  hasSource: boolean
  createdBy: number | null
  returnedAt: string | null
  createdByName: string
  createdAt: string
}
// Переключатели моделей ИИ маркировок; available: false — у сервера нет ключа. models — из чего можно выбрать
// модель слота (старый сервер не присылает — выбора нет). photo — вид обуви по фото («Оценить по фото»); у photo
// available: false — выбранная модель не настроена; старый сервер photo не присылает.
export type MarkingModel = { name: string; enabled: boolean; available: boolean; models?: string[] }
export type MarkingAISettings = { first: MarkingModel; second: MarkingModel; photo?: MarkingModel }

// Vercel выкатывается раньше Render, а превью ветки ходит в прод: поля, которых нет у старого сервера, — запасными значениями.
const summary = (item: Partial<MarkingFileSummary> & { id: number }): MarkingFileSummary => ({
  id: item.id, name: item.name ?? '', sheet: item.sheet ?? '', rows: item.rows ?? 0, ready: item.ready ?? 0,
  ask: item.ask ?? 0, checked: item.checked ?? false, remarks: item.remarks ?? 0, checkedRows: item.checkedRows ?? 0, sent: item.sent ?? 0,
  processing: item.processing ?? 0, received: item.received ?? 0, exportedAt: item.exportedAt ?? null, hasSource: item.hasSource ?? false,
  createdBy: item.createdBy ?? null, returnedAt: item.returnedAt ?? null, createdByName: item.createdByName ?? '', createdAt: item.createdAt ?? '',
})

const file = (body: MarkingFile): MarkingFile => ({
  ...body, sheets: body.sheets ?? [], fields: body.fields ?? [], rows: body.rows ?? [], ai: body.ai ?? { used: [], error: '' },
  check: body.check ?? null, exportedAt: body.exportedAt ?? null, hasSource: body.hasSource ?? false,
  photoKinds: body.photoKinds ?? true, sent: body.sent ?? false, createdBy: body.createdBy ?? null, returnedAt: body.returnedAt ?? null, createdByName: body.createdByName ?? '', createdAt: body.createdAt ?? '',
})

const filePath = (id: number) => `/api/marking/files/${id}`

// Только что созданный файл (с итогом ИИ, которого нет в GET): страница файла забирает его один раз вместо GET.
let created: MarkingFile | null = null

// Маркировки (только администратор): Excel поставщика → строки в порядке столбцов m-ark.asia; каждый файл хранится на сервере.
export const markingApi = {
  files: () => request<MarkingFileSummary[]>('/api/marking/files').then((list) => (Array.isArray(list) ? list : []).map(summary)),
  // Новый заказ (клиент — создавший аккаунт). Разбор (словарь, ИИ, фото) идёт до двух минут; ответ — уже сохранённый файл.
  createFile: async (upload: File, sheet?: string): Promise<MarkingFile> => {
    const form = new FormData()
    form.append('file', upload)
    if (sheet) form.append('sheet', sheet)
    const response = await fetch('/api/marking/files', { method: 'POST', credentials: 'include', body: form })
    const body = await response.json().catch(() => ({})) as MarkingFile & { error?: { message?: string } }
    if (!response.ok) throw new Error(body.error?.message ?? 'Не удалось разобрать файл')
    created = file(body)
    return created
  },
  // Ответ создания этого файла, если его ещё не забрали; второй раз — undefined (обычное открытие — через file).
  takeCreated: (id: number): MarkingFile | undefined => {
    if (created?.id !== id) return undefined
    const taken = created
    created = null
    return taken
  },
  // Нет такого файла — ошибка со status 404 и понятным текстом (удалили или ссылка неверная).
  file: (id: number) => request<MarkingFile>(filePath(id)).then(file, (reason: Error & { status?: number }) => {
    if (reason.status === 404) throw Object.assign(new Error('Файл не найден: его удалили или ссылка неверная'), { status: 404 })
    throw reason
  }),
  // Сохранить таблицу целиком; sheet — лист, к которому относятся строки (на сервере уже другой — 409); remarks —
  // только когда список неразобранных замечаний изменился (нет — не трогать). Ответ — строки после пересчёта полей
  // правила маркировок; старый сервер отвечает 204 без тела — undefined.
  saveFile: (id: number, sheet: string, rows: MarkingRow[], remarks?: MarkingRemark[]): Promise<MarkingRow[] | undefined> =>
    request<{ rows?: MarkingRow[] } | undefined>(filePath(id), { method: 'PUT', body: JSON.stringify(remarks ? { sheet, rows, remarks } : { sheet, rows }) })
      .then((body) => body?.rows),
  // Разобрать заново по другому листу (нужен сохранённый исходник); проверка и отметка о выгрузке сбрасываются.
  changeSheet: (id: number, sheet: string) =>
    request<MarkingFile>(`${filePath(id)}/sheet`, { method: 'POST', body: JSON.stringify({ sheet }) }).then(file),
  // Вид обуви и цвет по фото каждой строки (ИИ на сервере, до ~4 минут); ответ — файл после сохранения таблицы.
  photoKinds: (id: number) => request<MarkingFile>(`${filePath(id)}/photo-kinds`, { method: 'POST' }).then(file),
  // ИИ проверяет СОХРАНЁННУЮ таблицу (ничего не меняет — только замечания, они сохраняются на сервере).
  checkFile: (id: number) => request<MarkingCheck>(`${filePath(id)}/check`, { method: 'POST' }),
  // Отметка о выгрузке после «Скопировать для сайта».
  markExported: (id: number) => request<void>(`${filePath(id)}/exported`, { method: 'POST' }),
  // Клиент отправляет заказ на модерацию импортеру (не готов — 400 с причиной, уже отправлен — 409).
  submitFile: (id: number) => request<void>(`${filePath(id)}/submit`, { method: 'POST' }),
  // Импортер или администратор возвращает отправленный заказ клиенту на доработку.
  returnFile: (id: number) => request<void>(`${filePath(id)}/return`, { method: 'POST' }),
  deleteFile: (id: number) => request<void>(filePath(id), { method: 'DELETE' }),
  // Превью фото строк: sourceRow (строкой) → data: URL ~96 px; нет фото — пустой объект.
  photos: (id: number) => request<{ photos?: Record<string, string> }>(`${filePath(id)}/photos`).then((body) => body.photos ?? {}),
  // Фото строки в полном размере — адрес для <img src> (cookie того же домена).
  photoUrl: (id: number, sourceRow: number) => `${filePath(id)}/photos/${sourceRow}`,
  aiSettings: () => request<MarkingAISettings>('/api/marking/ai'),
  // models — выбор модели слота и настройки оценки по фото; не заданное не меняется.
  changeAiSettings: (firstEnabled: boolean, secondEnabled: boolean,
    models?: { firstModel?: string; secondModel?: string; photoEnabled?: boolean; photoModel?: string }) =>
    request<MarkingAISettings>('/api/marking/ai', { method: 'PUT', body: JSON.stringify({ firstEnabled, secondEnabled, ...models }) }),
}
