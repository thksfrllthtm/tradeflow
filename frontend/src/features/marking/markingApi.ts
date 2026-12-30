import { request } from '@/shared/api/client'
import { RuleGroup } from '../markingRules/markingRulesApi'

// Ячейка результата: source — что было в файле; status: ok — подошло как есть, fixed — исправил словарь,
// прошлое решение человека или пересчёт, ai — решил ИИ (by — модели), ask — нужен человек (options — варианты,
// сначала вероятные; note — в чём вопрос).
export type MarkingStatus = 'ok' | 'fixed' | 'ai' | 'ask'
// reason — причина вопроса (ask) с сервера или пересчёта: 'boxes' — коробок × пар ≠ итого / итого не делится на коробки,
// 'sizes' — размеры не сходятся с итого; нет — не размечена. was — значение до замены ИИ по фото («Оценить по фото»);
// пусто или нет — ИИ не заменял; правка человека его убирает (applyEdit).
export type MarkingCell = { source: string; value: string; status: MarkingStatus; by?: string; options?: string[]; note?: string; reason?: string; was?: string; from?: string }
// Статус строки на третьем этапе — ставит сотрудник (клиент только видит): processing — на обработке, received —
// маркировка получена (marks — сколько кодов выдано, сами коды — markingApi.marks), rejected — отклонена (stageNote —
// причина). Нет stage — статуса нет. boxNo — номер строки для кода коробки (общий счётчик с 15271, выдаётся с первыми
// кодами строки; клиенту до открытия маркировок не приходит). Сохранение таблицы (saveFile) эти поля не меняет:
// сервер берёт сохранённые. applied — владелец отметил, что коды строки нанесены на товар (вся строка; нет — false).
// locked — у строки уже есть выданные коды (клиенту — и когда их число от него скрыто): строка закрыта — менять её
// значения и удалять её сервер не даёт (409).
// edit — правка строки после выдачи кодов или отклонения: 'asked' — владелец заказа просит импортёра разрешить изменить строку (коды ещё
// целы), 'open' — строка открыта владельцу (разрешили, либо её добавили по разрешению): он правит её и в отправленном
// заказе, пока не отправит на модерацию; 'refused' — импортёр отказал, причина — editNote. added — строку добавили
// вручную: в Excel её нет, фото к ней загружают отдельно (uploadRowPhoto). Эти поля сохранение таблицы тоже не меняет.
// У владельца отправленного заказа locked — и у строки без кодов, если она не 'open'.
export type MarkingStage = 'processing' | 'received' | 'rejected'
export type MarkingRowEdit = 'asked' | 'open' | 'refused'
export type MarkingRow = { sourceRow: number; cells: Record<string, MarkingCell>; stage?: MarkingStage; stageNote?: string; marks?: number; boxNo?: number; applied?: boolean; locked?: boolean; edit?: MarkingRowEdit; editNote?: string; added?: boolean }
// options — только у полей-списков (значения выпадающего списка m-ark.asia); rule — поле правила маркировок (документ,
// производитель, КП ВЭД, ТН ВЭД, GPC): считает сервер, вопросы в нём не держат проверку и отправку на модерацию.
// added — значения, добавленные в список импортером или администратором (часть options; их можно переименовать и удалить).
// Встроенные значения списка можно только удалить (скрыть), кроме закрытых полей — fixed.
export type MarkingField = { key: string; title: string; options?: string[]; added?: string[]; rule?: boolean; fixed?: boolean }
// Список поля после правки: value — значение, как оно записано в списке (при добавлении уже бывшего — прежнее написание).
export type MarkingOptions = { field: string; options: string[]; added: string[]; value?: string }
// skipped — сколько сочетаний проверки ИИ не проверил (проверила только программа); нет — 0.
export type MarkingAI = { used: string[]; error: string; skipped?: number }
export type MarkingResult = { fileName: string; sheets: string[]; sheet: string; fields: MarkingField[]; rows: MarkingRow[]; ai: MarkingAI }
// Замечание проверки: rows — номера строк файла (sourceRow), field — ключ поля, suggestion — значение из списка сайта
// (если ИИ уверен), byPhoto — предложено по фото. Замечания дают и программа, и ИИ; checked — сколько разных
// сочетаний проверил ИИ; stale — после проверки таблицу изменили, нужно проверить заново (нет — false).
export type MarkingRemark = { rows: number[]; field: string; text: string; suggestion?: string; byPhoto?: boolean }
export type MarkingCheck = { remarks: MarkingRemark[]; checked: number; ai: MarkingAI; stale?: boolean }
// Готовые тексты документа и производителя — как их ставит правило ('' — не заданы).
type RuleProfileValues = { document: string; producer: string }
export type MarkingRuleValues = { groups: RuleGroup[]; adult: RuleProfileValues; child: RuleProfileValues; adultMore?: RuleProfileValues[]; childMore?: RuleProfileValues[] }
// Кто ведёт заказ: importerId, importerName — принявший его импортер (у заказа поставщика и клиента — выбранный при создании) или
// сам владелец-импортер (нет — null и ''); free — отправлен на модерацию, владелец не импортер и никто не взял. Клиенту
// в файле сервер отдаёт то же (free — можно вернуть на правку); в списке — импортёра, а free — false.
export type MarkingAssignee = { importerId: number | null; importerName: string; free: boolean }
// Сколько кодов строки дошло до каждого шага: отправлено логистике, принято логистикой, принято импортёром, введено
// в оборот (вместе с переданными дальше), у клиента; clientWaiting — передано клиенту и ждёт его приёмки (нет — 0). Коды строки
// переданы не клиенту заказа: recipient — имена таких получателей, otherWaiting — сколько кодов из clientWaiting ждёт приёмки у
// них; нет — полей нет. Номера накладных через «, »: importerBills — импортёру, clientBills — клиенту; holder — имя импортёра, который
// принял коды строки, но заказ не ведёт. Сервер отдаёт их только тем, кому можно, остальным полей нет.
export type CodePath = { shipped: number; accepted: number; importer: number; circulated: number; handed: number; clientWaiting?: number; recipient?: string; otherWaiting?: number; importerBills?: string; clientBills?: string; holder?: string }
// Файл на сервере: таблица (ai — итог ИИ при разборе, до первой проверки), последняя проверка (null — не
// проверяли; remarks — только неразобранные), хранится ли исходный Excel (без него лист не сменить),
// sent — заказ отправлен на модерацию (клиенту-владельцу — только чтение, пока импортер не вернёт); createdBy — id
// владельца (null — нет); returnedAt — когда вернули на доработку (null — не возвращали или отправлен снова);
// updatedAt — когда заказ последний раз сохраняли (старый сервер не присылает — пусто). clientNoLogin — клиент заказа сам
// войти не может (нет входа или отключён): коды за него наносит и отправляет сотрудник (клиенту и логисту — false);
// shippedRows — строки (sourceRow), хоть один код которых в передаче логистике (старый сервер — нет поля);
// parsing — ИИ ещё подбирает значения: сервер отклоняет любое изменение заказа, кроме удаления (409; старый сервер — false).
export type MarkingFile = MarkingResult & {
  id: number
  check: MarkingCheck | null
  hasSource: boolean
  // Кнопка «Оценить по фото»: оценка включена и модель настроена (старый сервер не присылает — true).
  photoKinds: boolean
  // «Заполнить по правилу» уже нажимали: до этого столбцы правила пустые и вопросов по ним нет (старый сервер — true).
  rulesApplied: boolean
  // Реквизиты производителей из правила — для «Скопировать для сайта» (только сотруднику; старый сервер и клиент — нет).
  producers?: { name: string; taxId: string; address: string }[]
  // Значения правила для ручного заполнения его столбцов — и до «Заполнить по правилу» (клиенту, поставщику и логисту — нет).
  rule?: MarkingRuleValues
  sent: boolean
  createdBy: number | null
  returnedAt: string | null
  // Заказ загрузил клиент (старый сервер не присылает — false).
  clientOrder: boolean
  // Когда маркировки открыли клиенту (null — закрыты: клиент видит строки «на обработке», без кодов).
  marksOpenedAt: string | null
  // Заказ с клиентом создал импортёр: коды наносит и отправляет он сам (как importerActs в списке; старый сервер — false).
  importerActs: boolean
  createdByName: string
  // Клиент заказа (аккаунт с ролью «Клиент»); null и пусто — клиента нет.
  clientId: number | null
  clientName: string
  createdAt: string
  updatedAt: string
  // Путь кодов: номер строки (sourceRow) → сколько её кодов отправлено логистике, принято логистикой, принято
  // импортёром, введено в оборот и передано клиенту; строк без отправленных кодов нет.
  codePath: Record<number, CodePath>
  clientNoLogin?: boolean
  shippedRows?: number[]
  parsing?: boolean
  // Владелец отправленного заказа просит импортёра добавить столько строк (0 — просьбы нет); rowsNote — причина
  // последнего отказа ('' — нет). Старый сервер — 0 и ''.
  rowsAsked: number
  rowsNote: string
} & MarkingAssignee
// Строка списка файлов (заказ): rows — строк, ready — строк без вопросов, ask — ячеек
// с вопросом, checked — проверку запускали, checkedRows — строк проверено программой, remarks — неразобранных замечаний;
// sent, processing, received, rejected — строк отправлено на модерацию, на обработке, с полученными маркировками, отклонено;
// createdBy — id владельца (null — нет); returnedAt — когда вернули на доработку (null — не возвращали или отправлен снова);
// updatedAt — когда заказ последний раз сохраняли (старый сервер — пусто);
// waiting — строк с вопросами (и у отправленного заказа); у отправленного checkedRows равно rows;
// aiSkipped — ИИ проверил не всё, остальное только программа (клиенту сервер отдаёт false);
// shipped, shippedPart — строк, у которых в передачах логистике все коды и часть кодов; accepted, acceptedPart — все
// и часть кодов приняла логистика (накопительно); importer, importerPart — все и часть кодов принял импортёр;
// circulated, circulatedPart — все и часть кодов введены в оборот; handed, handedPart — все и часть кодов переданы клиенту; applied — строк, коды которых владелец отметил нанесёнными.
// Логистике (cargo) rows — строк из её передач (кроме отклонённых), cargoWaiting — из них ждут её приёмки
// (остальным и старому серверу — 0); этапы — по её кодам. holdsCodes — импортёр держит коды этого заказа, даже если ведёт его
// не он (остальным и старому серверу — false). clientNoLogin — как в файле; marksOpened — маркировки открыты клиенту;
// clientWaiting — строк, все или часть кодов которых ждут приёмки клиентом заказа; parsing — как в файле.
// direct — строк, все коды которых ушли импортёру напрямую, без логистики (они и в shipped, и в accepted, и в importer).
// Импортёру, по его кодам (остальным — 0): importerWaiting — строк ждут его приёмки от логистики, toCirculate — приняты им и не
// введены в оборот, toHand — введены в оборот и не переданы клиенту. importerActs — заказ с клиентом создал импортёр: коды наносит
// и отправляет он сам. Старый сервер этих полей не присылает — 0 и false.
export type MarkingFileSummary = {
  id: number
  name: string
  sheet: string
  rows: number
  ready: number
  waiting: number
  ask: number
  checked: boolean
  remarks: number
  checkedRows: number
  sent: number
  processing: number
  received: number
  rejected: number
  hasSource: boolean
  createdBy: number | null
  returnedAt: string | null
  createdByName: string
  clientId: number | null
  clientName: string
  createdAt: string
  updatedAt: string
  aiSkipped: boolean
  shipped: number
  shippedPart: number
  accepted: number
  acceptedPart: number
  importer: number
  importerPart: number
  circulated: number
  circulatedPart: number
  handed: number
  handedPart: number
  applied: number
  cargoWaiting: number
  holdsCodes: boolean
  clientNoLogin?: boolean
  marksOpened?: boolean
  clientWaiting?: number
  parsing?: boolean
  direct: number
  importerWaiting: number
  toCirculate: number
  toHand: number
  importerActs: boolean
  // Правка после кодов: editAsked — строк, которые владелец просит разрешить изменить; editOpen — строк, открытых
  // владельцу для правки; rowsAsked — столько строк владелец просит добавить (0 — просьбы нет). Старый сервер — 0.
  editAsked: number
  editOpen: number
  rowsAsked: number
} & MarkingAssignee
// Переключатели моделей ИИ маркировок; available: false — у сервера нет ключа. models — из чего можно выбрать
// модель слота (старый сервер не присылает — выбора нет). photo — вид обуви по фото («Оценить по фото»); у photo
// available: false — выбранная модель не настроена; старый сервер photo не присылает.
export type MarkingModel = { name: string; enabled: boolean; available: boolean; models?: string[] }
// Клиент для выбора — при создании заказа и в окне «Передать клиенту». noLogin — у клиента нет входа: принять накладную некому;
// bin — его ИИН/БИН из прошлых актов этого импортёра; нет и у старого сервера — полей нет.
export type MarkingClient = { id: number; name: string; noLogin?: boolean; bin?: string }
export type MarkingAISettings = { first: MarkingModel; second: MarkingModel; photo?: MarkingModel }

// Vercel выкатывается раньше Render, а превью ветки ходит в прод: поля, которых нет у старого сервера, — запасными значениями.
const summary = (item: Partial<MarkingFileSummary> & { id: number }): MarkingFileSummary => ({
  id: item.id, name: item.name ?? '', sheet: item.sheet ?? '', rows: item.rows ?? 0, ready: item.ready ?? 0,
  waiting: item.waiting ?? Math.max(0, (item.rows ?? 0) - (item.ready ?? 0)),
  ask: item.ask ?? 0, checked: item.checked ?? false, remarks: item.remarks ?? 0, checkedRows: item.checkedRows ?? 0, sent: item.sent ?? 0,
  processing: item.processing ?? 0, received: item.received ?? 0, rejected: item.rejected ?? 0, hasSource: item.hasSource ?? false,
  createdBy: item.createdBy ?? null, returnedAt: item.returnedAt ?? null, createdByName: item.createdByName ?? '', clientId: item.clientId ?? null, clientName: item.clientName ?? '', createdAt: item.createdAt ?? '', updatedAt: item.updatedAt ?? '', aiSkipped: item.aiSkipped ?? false,
  shipped: item.shipped ?? 0, shippedPart: item.shippedPart ?? 0, accepted: item.accepted ?? 0, acceptedPart: item.acceptedPart ?? 0, importer: item.importer ?? 0, importerPart: item.importerPart ?? 0,
  circulated: item.circulated ?? 0, circulatedPart: item.circulatedPart ?? 0, handed: item.handed ?? 0, handedPart: item.handedPart ?? 0, applied: item.applied ?? 0,
  cargoWaiting: item.cargoWaiting ?? 0, holdsCodes: item.holdsCodes ?? false,
  clientNoLogin: item.clientNoLogin ?? false, marksOpened: item.marksOpened ?? false, clientWaiting: item.clientWaiting ?? 0, parsing: item.parsing ?? false,
  direct: item.direct ?? 0, importerWaiting: item.importerWaiting ?? 0, toCirculate: item.toCirculate ?? 0, toHand: item.toHand ?? 0, importerActs: item.importerActs ?? false,
  editAsked: item.editAsked ?? 0, editOpen: item.editOpen ?? 0, rowsAsked: item.rowsAsked ?? 0,
  importerId: item.importerId ?? null, importerName: item.importerName ?? '', free: item.free ?? false,
})

// ИИ ещё подбирает значения (parsing): пояснение ячейки-вопроса («ИИ не ответил») пока неправда — не показываем нигде.
const withoutAskNotes = (rows: MarkingRow[]) => rows.map((row) => ({ ...row, cells: Object.fromEntries(Object.entries(row.cells)
  .map(([key, cell]) => [key, cell.status === 'ask' ? { ...cell, note: undefined } : cell])) }))

const file = (body: MarkingFile): MarkingFile => ({
  ...body, sheets: body.sheets ?? [], fields: body.fields ?? [], rows: body.parsing ? withoutAskNotes(body.rows ?? []) : body.rows ?? [], ai: body.ai ?? { used: [], error: '' },
  check: body.check ?? null, hasSource: body.hasSource ?? false,
  photoKinds: body.photoKinds ?? true, rulesApplied: body.rulesApplied ?? true, sent: body.sent ?? false, createdBy: body.createdBy ?? null, returnedAt: body.returnedAt ?? null,
  clientOrder: body.clientOrder ?? false, marksOpenedAt: body.marksOpenedAt ?? null, importerActs: body.importerActs ?? false, createdByName: body.createdByName ?? '', clientId: body.clientId ?? null, clientName: body.clientName ?? '', createdAt: body.createdAt ?? '', updatedAt: body.updatedAt ?? '',
  importerId: body.importerId ?? null, importerName: body.importerName ?? '', free: body.free ?? false, codePath: body.codePath ?? {},
  clientNoLogin: body.clientNoLogin ?? false, shippedRows: body.shippedRows ?? [], parsing: body.parsing ?? false,
  rowsAsked: body.rowsAsked ?? 0, rowsNote: body.rowsNote ?? '',
})

const filePath = (id: number) => `/api/marking/files/${id}`

// Маркировки (только администратор): Excel поставщика → строки в порядке столбцов m-ark.asia; каждый файл хранится на сервере.
export const markingApi = {
  files: () => request<MarkingFileSummary[]>('/api/marking/files').then((list) => (Array.isArray(list) ? list : []).map(summary)),
  // Активные клиенты для выбора — в заказе и в окне «Передать клиенту» (клиенту — 403, ему не нужно).
  clients: () => request<MarkingClient[]>('/api/marking/clients').then((list) => Array.isArray(list) ? list : []),
  // Клиент созданного заказа — сотруднику; уже не сменить (заказ создал он сам, маркировки открыты, коды отправлены) — 409.
  setClient: (id: number, clientId: number) => request<void>(`${filePath(id)}/client`, { method: 'PUT', body: JSON.stringify({ clientId }) }),
  // Новый заказ. clientId — клиент заказа: обязателен всем, кроме клиента (у него сервер берёт его самого); importerId —
  // импортёр: обязателен поставщику и клиенту, остальным не нужен. Ответ — сохранённый файл сразу после чтения таблицы; значения ИИ
  // подбирает в фоне (parsing).
  createFile: async (upload: File, { sheet, clientId, importerId }: { sheet?: string; clientId?: number; importerId?: number } = {}): Promise<MarkingFile> => {
    const form = new FormData()
    form.append('file', upload)
    if (sheet) form.append('sheet', sheet)
    if (clientId !== undefined) form.append('clientId', String(clientId))
    if (importerId !== undefined) form.append('importerId', String(importerId))
    const response = await fetch('/api/marking/files', { method: 'POST', credentials: 'include', body: form })
    const body = await response.json().catch(() => ({})) as MarkingFile & { error?: { message?: string } }
    if (!response.ok) throw new Error(body.error?.message ?? 'Не удалось разобрать файл')
    return file(body)
  },
  // Нет такого файла — ошибка со status 404 и понятным текстом (удалили или ссылка неверная).
  file: (id: number) => request<MarkingFile>(filePath(id)).then(file, (reason: Error & { status?: number }) => {
    if (reason.status === 404) throw Object.assign(new Error('Файл не найден: его удалили или ссылка неверная'), { status: 404 })
    throw reason
  }),
  // Сохранить таблицу; sheet — лист, к которому относятся строки (на сервере уже другой — 409); remarks — только когда
  // список неразобранных замечаний изменился (нет — не трогать). changed, removed — номера строк (sourceRow), которые
  // изменил или удалил этот человек: остальные сервер берёт сохранённые — чужие правки не затираются. Ответ — таблица
  // после этого и пересчёта полей правила и stale — устарела ли проверка (старый сервер их не шлёт); 204 без тела — undefined.
  saveFile: (id: number, sheet: string, rows: MarkingRow[], remarks?: MarkingRemark[], changed?: number[], removed?: number[]): Promise<{ rows?: MarkingRow[]; stale?: boolean } | undefined> =>
    request<{ rows?: MarkingRow[]; stale?: boolean } | undefined>(filePath(id), { method: 'PUT', body: JSON.stringify({ sheet, rows, remarks, changed, removed }) }),
  // Разобрать заново по другому листу (нужен сохранённый исходник); проверка сбрасывается.
  changeSheet: (id: number, sheet: string) =>
    request<MarkingFile>(`${filePath(id)}/sheet`, { method: 'POST', body: JSON.stringify({ sheet }) }).then(file),
  // Вид обуви и цвет по фото каждой строки (ИИ на сервере, до ~4 минут); ответ — файл после сохранения таблицы.
  photoKinds: (id: number) => request<MarkingFile>(`${filePath(id)}/photo-kinds`, { method: 'POST' }).then(file),
  // «Наименование» по фото в пустые ячейки (ИИ на сервере, до ~4 минут); ответ — файл после сохранения таблицы.
  photoNames: (id: number) => request<MarkingFile>(`${filePath(id)}/photo-names`, { method: 'POST' }).then(file),
  // «Заполнить по правилу»: сервер ставит отметку и считает столбцы правила (пустое наименование — 400); ответ — файл.
  applyRules: (id: number) => request<MarkingFile>(`${filePath(id)}/rules`, { method: 'POST' }).then(file),
  // Статус строк (администратор и импортер, который ведёт заказ; остальным 403): rows — номера строк файла (sourceRow)
  // или all: true — все строки (только со stage 'received': «Отправить на получение маркировки» — коды всем строкам,
  // кроме отклонённых и уже получивших). stage '' — снять статус; 'rejected' — с причиной note; 'received' — сервер
  // выдаёт строке коды по «Итого пар». Таблицу изменили во время запроса — 409. Клиенту маркировки открывает и закрывает
  // сервер: открыты, пока у каждой строки есть маркировка или отказ. Ответ — файл целиком (с marksOpenedAt).
  setStages: (id: number, body: { rows?: number[]; all?: boolean; stage: MarkingStage | ''; note?: string }) =>
    request<MarkingFile>(`${filePath(id)}/stages`, { method: 'PUT', body: JSON.stringify(body) }).then(file),
  // Коды маркировки строки (sourceRow), по порядку выдачи; нет кодов — пустой список. Читает и клиент-владелец.
  marks: (id: number, sourceRow: number) => request<{ codes?: string[] }>(`${filePath(id)}/marks/${sourceRow}`).then((body) => body.codes ?? []),
  // Коды строки файлом Excel — адрес для <a href download> (cookie того же домена).
  rowCodesUrl: (id: number, sourceRow: number) => `${filePath(id)}/rows/${sourceRow}/codes.xlsx`,
  // Отметка «Коды нанесены» у строки (владелец заказа, а за клиента без входа — сотрудник; нельзя — 409 с причиной). Ответ — файл целиком.
  setApplied: (id: number, sourceRow: number, applied: boolean) =>
    request<MarkingFile>(`${filePath(id)}/rows/${sourceRow}/applied`, { method: 'POST', body: JSON.stringify({ applied }) }).then(file),
  // Та же отметка у нескольких строк (rows — номера строк файла) — всё или ничего (нельзя — 400/409 с причиной). Ответ — файл.
  setAppliedRows: (id: number, rows: number[], applied: boolean) =>
    request<MarkingFile>(`${filePath(id)}/rows/applied`, { method: 'POST', body: JSON.stringify({ rows, applied }) }).then(file),
  // Правка строки после выдачи кодов. Владелец заказа (клиент или поставщик) просит импортёра разрешить изменить строку
  // с кодами (askRowEdit; коды нанесены или уже отправлены — 409) и может отозвать просьбу (cancelRowEdit). Импортёр,
  // который ведёт заказ, или администратор отвечает (decideRowEdit): allow — коды строки стираются, строка открыта
  // владельцу (edit 'open'); отказ — с причиной note. Разрешение они же могут забрать (closeRowEdit): строка снова на
  // модерации как есть, владельцу закрыта (строка не на правке — 409). Ответ всех четырёх — файл целиком.
  askRowEdit: (id: number, sourceRow: number) =>
    request<MarkingFile>(`${filePath(id)}/rows/${sourceRow}/edit-request`, { method: 'POST' }).then(file),
  cancelRowEdit: (id: number, sourceRow: number) =>
    request<MarkingFile>(`${filePath(id)}/rows/${sourceRow}/edit-request`, { method: 'DELETE' }).then(file),
  decideRowEdit: (id: number, sourceRow: number, allow: boolean, note?: string) =>
    request<MarkingFile>(`${filePath(id)}/rows/${sourceRow}/edit-decision`, { method: 'POST', body: JSON.stringify({ allow, note }) }).then(file),
  closeRowEdit: (id: number, sourceRow: number) =>
    request<MarkingFile>(`${filePath(id)}/rows/${sourceRow}/edit-decision`, { method: 'DELETE' }).then(file),
  // Новая пустая строка в конце таблицы: сотруднику, который ведёт заказ, — всегда, владельцу-клиенту — пока заказ не
  // отправлен (отправлен — 409: строки просят через askRows). Ответ — файл целиком.
  addRow: (id: number) => request<MarkingFile>(`${filePath(id)}/rows`, { method: 'POST' }).then(file),
  // Владелец отправленного заказа просит добавить count строк (askRows), отзывает просьбу или убирает сообщение об
  // отказе (cancelRows). Импортёр или администратор отвечает (decideRows): allow — в конец таблицы добавляются пустые
  // строки, открытые владельцу; отказ — с причиной note. Ответ — файл целиком.
  askRows: (id: number, count: number) =>
    request<MarkingFile>(`${filePath(id)}/rows-request`, { method: 'POST', body: JSON.stringify({ count }) }).then(file),
  cancelRows: (id: number) => request<MarkingFile>(`${filePath(id)}/rows-request`, { method: 'DELETE' }).then(file),
  decideRows: (id: number, allow: boolean, note?: string) =>
    request<MarkingFile>(`${filePath(id)}/rows-decision`, { method: 'POST', body: JSON.stringify({ allow, note }) }).then(file),
  // Фото добавленной строки (JPG или PNG до 10 МБ): тому, кто сейчас может править строку. После загрузки превью — заново photos().
  uploadRowPhoto: async (id: number, sourceRow: number, photo: File): Promise<void> => {
    const form = new FormData()
    form.append('photo', photo)
    const response = await fetch(`${filePath(id)}/rows/${sourceRow}/photo`, { method: 'POST', credentials: 'include', body: form })
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: { message?: string } }
      throw new Error(body.error?.message ?? 'Не удалось загрузить фото')
    }
  },
  // Коды нескольких строк одним Excel — адрес для <a href download>; rows — номера строк файла через запятую.
  codesUrl: (id: number, rows: number[]) => `${filePath(id)}/codes.xlsx?rows=${rows.join(',')}`,
  // ИИ проверяет СОХРАНЁННУЮ таблицу (ничего не меняет — только замечания, они сохраняются на сервере).
  checkFile: (id: number) => request<MarkingCheck>(`${filePath(id)}/check`, { method: 'POST' }),
  // Клиент отправляет заказ на модерацию импортеру (не готов — 400 с причиной, уже отправлен — 409).
  submitFile: (id: number) => request<void>(`${filePath(id)}/submit`, { method: 'POST' }),
  // Импортер (только на заказе, который ведёт) или администратор возвращает отправленный заказ клиенту на доработку.
  returnFile: (id: number) => request<void>(`${filePath(id)}/return`, { method: 'POST' }),
  // Клиент забирает отправленный заказ на правку, пока его никто не взял (уже взят или не на модерации — 409).
  withdrawFile: (id: number) => request<void>(`${filePath(id)}/withdraw`, { method: 'POST' }),
  // Импортер берёт свободный заказ (уже взят или не на модерации — 409) и отказывается от взятого; администратор
  // освобождает заказ (releaseFile) или закрепляет его за импортером (assignFile).
  takeFile: (id: number) => request<void>(`${filePath(id)}/take`, { method: 'POST' }),
  releaseFile: (id: number) => request<void>(`${filePath(id)}/release`, { method: 'POST' }),
  assignFile: (id: number, userId: number) => request<void>(`${filePath(id)}/assignee`, { method: 'PUT', body: JSON.stringify({ userId }) }),
  deleteFile: (id: number) => request<void>(filePath(id), { method: 'DELETE' }),
  // Превью фото строк: sourceRow (строкой) → data: URL ~96 px; нет фото — пустой объект.
  photos: (id: number) => request<{ photos?: Record<string, string> }>(`${filePath(id)}/photos`).then((body) => body.photos ?? {}),
  // Фото строки в полном размере — адрес для <img src> (cookie того же домена).
  photoUrl: (id: number, sourceRow: number) => `${filePath(id)}/photos/${sourceRow}`,
  // Значения списков полей (импортер, администратор): добавить, переименовать и удалить добавленное (встроенное,
  // дубль или значение из правила маркировок — 409 с причиной).
  addOption: (field: string, value: string) =>
    request<MarkingOptions>('/api/marking/options', { method: 'POST', body: JSON.stringify({ field, value }) }),
  renameOption: (field: string, value: string, to: string) =>
    request<MarkingOptions>('/api/marking/options', { method: 'PUT', body: JSON.stringify({ field, value, to }) }),
  deleteOption: (field: string, value: string) =>
    request<MarkingOptions>(`/api/marking/options?${new URLSearchParams({ field, value })}`, { method: 'DELETE' }),
  aiSettings: () => request<MarkingAISettings>('/api/marking/ai'),
  // models — выбор модели слота и настройки оценки по фото; не заданное не меняется.
  changeAiSettings: (firstEnabled: boolean, secondEnabled: boolean,
    models?: { firstModel?: string; secondModel?: string; photoEnabled?: boolean; photoModel?: string }) =>
    request<MarkingAISettings>('/api/marking/ai', { method: 'PUT', body: JSON.stringify({ firstEnabled, secondEnabled, ...models }) }),
}
