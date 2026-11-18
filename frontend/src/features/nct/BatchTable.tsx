import { CSSProperties, KeyboardEvent, MouseEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { ConfirmOptions } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { CopyColumn } from '@/shared/components/CopyCode/CopyColumn'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { AlertIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ExternalIcon } from '@/shared/components/icons'
import { excelCodeColumnHtml } from '@/shared/lib/excelColumn'
import { plural } from '@/shared/lib/plural'
import { formatCode } from '@/shared/tnved/codes'
import { batchCommon, candidateScore, duplicateNames, fieldLabels, needsAction, ntinSources, RowGroup, rowGroups, rowNumbers, sameErrorRows, statusLabels } from './nct'
import { Duplicate, NctRow, nctApi } from './nctApi'
import '@/shared/styles/list-page.css'
import './BatchTable.css'

// Дополнительные колонки (меню «Колонки» у страницы) — только текст.
export type TableColumn = 'country' | 'unit' | 'maker' | 'name_kk' | 'short_name_ru'
export const optionalColumns: { key: TableColumn; label: string }[] = [
  { key: 'country', label: 'Страна' }, { key: 'unit', label: 'Единица' }, { key: 'maker', label: 'Производитель' },
  { key: 'name_kk', label: 'Полное наим. (қаз)' }, { key: 'short_name_ru', label: 'Краткое наим. (рус)' },
]
const columnText: Record<TableColumn, (row: NctRow) => string> = {
  country: (row) => row.fields.country,
  unit: (row) => row.fields.quantity ? `${row.fields.measure_unit}, код ${row.fields.quantity}` : row.fields.measure_unit,
  maker: (row) => row.fields.a4282e5d,
  name_kk: (row) => row.fields.name_kk,
  short_name_ru: (row) => row.fields.short_name_ru,
}
const columnWidth: Record<TableColumn, number> = { country: 120, unit: 140, maker: 220, name_kk: 260, short_name_ru: 220 }
// Ширина постоянных колонок без наименования (BatchTable.css) и наименьшая ширина наименования.
const fixedWidth = 44 + 60 + 240 + 140 + 200 + 170
const minNameWidth = 320

// Состояние строки в таблице — шаг работы; группа показывает самое важное из своих строк.
// publish — НКТ одобрил, автопубликация не прошла: ждёт сотрудника («Опубликовать»), а не НКТ.
export type RowState = 'action' | 'publish' | 'check' | 'nkt' | 'ready' | 'done'
const stateOrder: RowState[] = ['action', 'publish', 'check', 'nkt', 'ready', 'done']
export const stateLabels: Record<RowState, { label: string; tone: string }> = {
  action: { label: 'Нужно действие', tone: 'error' }, publish: { label: 'Готов к публикации', tone: 'warn' }, check: { label: 'Проверить ОКТРУ', tone: 'warn' }, nkt: { label: 'В НКТ', tone: 'info' },
  ready: { label: 'Готов к отправке', tone: '' }, done: { label: 'Получен', tone: 'ok' },
}

export function rowState(row: NctRow): RowState {
  if (needsAction(row)) return 'action'
  if (row.ntin) return 'done'
  if (row.status === 'readyToPublish') return 'publish'
  if (row.requestId !== null || row.status !== 'draft') return 'nkt'
  return row.oktruConfirmed && row.fields.oktru ? 'ready' : 'check'
}

// В группе разные ОКТРУ (сервер не меняет уже подтверждённые): общий не показываем, у строк — свой.
export const mixedOktru = (rows: NctRow[]) => new Set(rows.map((row) => row.fields.oktru)).size > 1

export const groupState = (rows: NctRow[]): RowState => stateOrder[Math.min(...rows.map((row) => stateOrder.indexOf(rowState(row))))]

// NTIN группы одной строкой: все получены — «N кодов»; часть ждёт НКТ — «Ждём ответ НКТ, N заявок»; иначе null («—»).
export function groupNtin(rows: NctRow[]): { kind: 'codes' | 'waiting'; count: number } | null {
  if (rows.every((row) => row.ntin)) return { kind: 'codes', count: rows.length }
  const waiting = rows.filter((row) => rowState(row) === 'nkt').length
  return waiting > 0 ? { kind: 'waiting', count: waiting } : null
}

// Что не так со строкой, ждущей действия: замечание модератора (первое), похожая карточка (самая похожая), прочее.
export type RowIssue =
  | { kind: 'remark'; text: string; code: string }
  | { kind: 'duplicate'; duplicate: Duplicate; total: number }
  | { kind: 'other'; text: string }

// Первая буква — строчной после двоеточия, если это не аббревиатура («Не заполнен» → «не заполнен», «ТН ВЭД» — как есть).
const lower = (text: string) => /^\p{Lu}\p{Ll}/u.test(text) ? text[0].toLowerCase() + text.slice(1) : text

export function rowIssue(row: NctRow): RowIssue | null {
  if (!needsAction(row)) return null
  const detail = row.statusDetail
  const remark = detail.revisionDetails?.[0]
  if (remark) return { kind: 'remark', code: remark.attributeCode,
    text: remark.comment.trim() || `замечание к полю «${fieldLabels[remark.attributeCode as keyof typeof fieldLabels] ?? remark.attributeCode}»` }
  if (row.duplicates.length > 0 && row.status === 'underRevision') {
    const [best] = [...row.duplicates].sort((a, b) => b.similarity - a.similarity)
    return { kind: 'duplicate', duplicate: best, total: row.duplicates.length }
  }
  if (row.error) return { kind: 'other', text: `Ошибка отправки: ${row.error}` }
  const said = [detail.comment, detail.reason].map((value) => value?.trim()).find(Boolean)
  if (row.status === 'rejected') return { kind: 'other', text: said ? `НКТ отклонил заявку: ${lower(said)}` : 'НКТ отклонил заявку.' }
  if (row.status === 'cancelled') return { kind: 'other', text: said ? `Заявка отозвана: ${lower(said)}` : 'Заявка отозвана: поправьте поля и отправьте снова.' }
  return { kind: 'other', text: said ? `НКТ вернул заявку: ${lower(said)}` : 'НКТ вернул заявку на доработку.' }
}

// Текст ошибки; count — у скольких строк группы она одна и та же.
export function issueText(issue: RowIssue, count = 1): string {
  if (issue.kind === 'remark') return `НКТ вернул ${count > 1 ? `${count} ${plural(count, 'заявку', 'заявки', 'заявок')}` : 'заявку'}: ${lower(issue.text)}`
  if (issue.kind === 'duplicate') {
    const { ntin, name, similarity } = issue.duplicate
    return `НКТ нашёл похожую карточку${ntin ? ` ${ntin}` : ''} «${name.trim()}» (${similarity.toFixed(0)}%). Возьмите её NTIN или подтвердите, что это другой товар.`
  }
  return count > 1 ? `${issue.text} (${count} ${plural(count, 'строка', 'строки', 'строк')})` : issue.text
}

// Одна ошибка на заголовке группы: все строки с ошибкой — с одной и той же (как «Применить к строкам с той же ошибкой»).
// Похожие карточки решаются по строке — их не объединяем. null — ошибки показываются у своих строк.
export function groupIssue(rows: NctRow[]): { issue: RowIssue; row: NctRow; count: number } | null {
  const failed = rows.filter(needsAction)
  if (failed.length === 0 || sameErrorRows(failed, failed[0]).length !== failed.length - 1) return null
  const issue = rowIssue(failed[0])
  return issue && issue.kind !== 'duplicate' ? { issue, row: failed[0], count: failed.length } : null
}

// «Заполнить» — только для полей заявки: другие атрибуты бэкенд отправлять не умеет (measure — единица с количеством).
const fillable = (code: string) => code === 'measure' || code in fieldLabels

// Русская часть наименования из инвойса (до «/китайский текст»).
const russianName = (name: string) => name.replace(/\s*\/[^/]*\p{Script=Han}[^/]*$/u, '').trim() || name

const requestsCount = (count: number) => `${count} ${plural(count, 'заявка', 'заявки', 'заявок')}`
const ntinColumn = (rows: NctRow[]) => [...rows].sort((a, b) => a.sourceRow - b.sourceRow).map((row) => row.ntin)
// Быстрое действие в строке: строку (и панель) не открывает.
const quick = (action: () => void) => (event: MouseEvent) => { event.stopPropagation(); action() }
const stop = (event: MouseEvent) => event.stopPropagation()

type Props = {
  // Что показать (уже отфильтровано вкладкой и поиском) и вся партия: «из стр. N», производитель партии, одноимённые строки.
  rows: NctRow[]
  allRows: NctRow[]
  // Партия готова: колонка «Заявка в НКТ» вместо «Статус».
  done: boolean
  columns: TableColumn[]
  selected: Set<number>
  onSelect: (ids: number[], on: boolean) => void
  // Открыть панель строки; focus — код атрибута для «Заполнить».
  onOpen: (rowId: number, focus?: string) => void
  busy: boolean
  running: string
  confirm: (rowIds: number[], key?: string) => void
  // question — вопрос перед действием; null — без вопроса.
  act: (question: ConfirmOptions | null, action: () => Promise<void>, key?: string) => void
  empty: ReactNode
  loading: boolean
}

// Таблица строк партии — только чтение, правка в боковой панели (Enter или щелчок по строке). Одинаковые товары —
// группой (раскрывается стрелкой, группа с ошибкой раскрыта сама); ошибка НКТ — блоком под наименованием с быстрыми решениями.
export function BatchTable(props: Props) {
  const { rows, allRows, done, columns, selected, onSelect, onOpen, empty, loading } = props
  const groups = useMemo(() => rowGroups(rows), [rows])
  const ntinFrom = useMemo(() => ntinSources(allRows), [allRows])
  const sameNames = useMemo(() => duplicateNames(allRows), [allRows])
  // Группа строки по всей партии (а не по вкладке): «как в стр. …» не показываем для строк той же группы.
  const groupOf = useMemo(() => new Map(rowGroups(allRows).flatMap((group) => group.rows.map((row) => [row.sourceRow, group.key] as const))), [allRows])
  const maker = useMemo(() => batchCommon(allRows).manufacturers[0]?.value ?? '', [allRows])
  // Раскрытие групп, которые сотрудник переключал сам; остальные — по ошибке.
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  // Строка, к которой перешли по «из стр. N»: прокрутка и короткая подсветка.
  const [flash, setFlash] = useState<number | null>(null)
  const refs = useRef(new Map<number, HTMLTableRowElement>())
  const extras = optionalColumns.filter((item) => columns.includes(item.key))
  const colSpan = 7 + extras.length
  const minWidth = fixedWidth + minNameWidth + extras.reduce((sum, item) => sum + columnWidth[item.key], 0)
  const allIds = rows.map((row) => row.id)

  useEffect(() => {
    if (flash === null) return
    const target = refs.current.get(flash)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    target?.focus({ preventScroll: true })
    const timer = window.setTimeout(() => setFlash(null), 1600)
    return () => window.clearTimeout(timer)
  }, [flash])

  // Сама раскрыта группа, где строка ждёт сотрудника: ошибка или «Опубликовать».
  const expanded = (group: RowGroup) => toggled[group.key] ?? group.rows.some((row) => needsAction(row) || rowState(row) === 'publish')

  // К строке-источнику NTIN: раскрыть её группу и подсветить; не видна во вкладке — открыть её панель.
  const goTo = (sourceRow: number) => {
    const group = groups.find((item) => item.rows.some((row) => row.sourceRow === sourceRow))
    const target = group?.rows.find((row) => row.sourceRow === sourceRow)
    if (!group || !target) {
      const other = allRows.find((row) => row.sourceRow === sourceRow)
      if (other) onOpen(other.id)
      return
    }
    if (group.rows.length > 1) setToggled((value) => ({ ...value, [group.key]: true }))
    setFlash(target.id)
  }

  // Enter — панель, ↑↓ — соседняя строка. Только когда фокус на самой строке, не на кнопке в ней.
  const onKey = (event: KeyboardEvent<HTMLTableRowElement>, rowId: number) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter') { event.preventDefault(); onOpen(rowId) }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling
      if (next instanceof HTMLElement) next.focus()
    }
  }

  const sameTag = (row: NctRow) => {
    const same = (sameNames.get(row.id) ?? []).filter((source) => groupOf.get(source) !== groupOf.get(row.sourceRow))
    return same.length > 0 && <span className="tag bt-same" title="Такое же наименование: НКТ может счесть строки похожими карточками">как в стр. {same.join(', ')}</span>
  }
  const makerTag = (row: NctRow) => {
    const value = row.fields.a4282e5d.trim()
    return value && value !== maker && <span className="tag bt-maker" title={value}>{value}</span>
  }

  const rowProps = (rowId: number, className: string[]) => ({
    tabIndex: 0, className: className.filter(Boolean).join(' ') || undefined,
    onClick: () => onOpen(rowId), onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => onKey(event, rowId),
  })
  const register = (rowId: number) => (element: HTMLTableRowElement | null) => {
    if (element) refs.current.set(rowId, element)
    else refs.current.delete(rowId)
  }
  const rowClass = (list: NctRow[]) => [list.some(needsAction) ? 'bt-error' : '', list.every((row) => selected.has(row.id)) ? 'bt-selected' : '']

  // Строка партии: отдельная (child = false) или внутри раскрытой группы — без повторов ТН ВЭД и ОКТРУ (oktru —
  // свой ОКТРУ у строки группы, где они разные).
  const single = (row: NctRow, child: boolean, showIssue: boolean, oktru = !child) => {
    const issue = showIssue ? rowIssue(row) : null
    const sub = !child && (makerTag(row) || sameTag(row))
    return <tr key={row.id} ref={register(row.id)} {...rowProps(row.id, [...rowClass([row]), child ? 'bt-child' : '', flash === row.id ? 'bt-flash' : ''])}>
      <CheckCell ids={[row.id]} selected={selected} onSelect={onSelect} label={`Выбрать строку ${row.sourceRow}`} />
      <td className="bt-num">{row.sourceRow}</td>
      <td className="bt-name-col">
        <span className="bt-line bt-name" title={row.source.name}>{russianName(row.source.name)}</span>
        {sub && <span className="bt-sub">{makerTag(row)}{sameTag(row)}</span>}
        {issue && <IssueBlock issue={issue} row={row} count={1} props={props} />}
      </td>
      <td className="bt-oktru">{oktru && <OktruCell rows={[row]} props={props} />}</td>
      <td className="bt-tnved">{!child && <code>{formatCode(row.fields.tnved)}</code>}</td>
      <td className="bt-ntin"><NtinCell row={row} from={ntinFrom.get(row.id)} onGoTo={goTo} props={props} /></td>
      <td className="bt-status">{done ? row.requestId ?? <span className="dir-none">—</span> : <StateDot state={rowState(row)} tip={statusLabels[row.status]} />}</td>
      {extras.map((item) => <td key={item.key}><span className="bt-line" title={columnText[item.key](row)}>{columnText[item.key](row)}</span></td>)}
    </tr>
  }

  // Заголовок группы одинаковых строк: стрелка, наименование ×N, номера строк; ОКТРУ и ТН ВЭД — общие, NTIN и статус — сводкой.
  const group = (item: RowGroup) => {
    const head = item.rows[0], open = expanded(item), ids = item.rows.map((row) => row.id)
    const shared = groupIssue(item.rows)
    const ntin = groupNtin(item.rows)
    const requests = item.rows.filter((row) => row.requestId !== null).length
    return [
      <tr key={item.key} {...rowProps(head.id, [...rowClass(item.rows), 'bt-group'])}>
        <CheckCell ids={ids} selected={selected} onSelect={onSelect} label={`Выбрать строки ${rowNumbers(item.rows.map((row) => row.sourceRow))}`} />
        <td className="bt-num">
          <IconButton tone="ghost" size="xs" label={open ? 'Свернуть группу' : 'Раскрыть группу'} aria-expanded={open}
            onClick={quick(() => setToggled((value) => ({ ...value, [item.key]: !open })))}>
            {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
          </IconButton>
        </td>
        <td className="bt-name-col">
          <span className="bt-name-line">
            <span className="bt-line bt-name" title={head.source.name}>{russianName(head.source.name)}</span>
            <span className="tag">×{item.rows.length}</span>
          </span>
          <span className="bt-sub">стр. {rowNumbers(item.rows.map((row) => row.sourceRow))}{makerTag(head)}{sameTag(head)}</span>
          {shared && <IssueBlock issue={shared.issue} row={shared.row} count={shared.count} props={props} />}
        </td>
        <td className="bt-oktru"><OktruCell rows={item.rows} props={props} /></td>
        <td className="bt-tnved"><code>{formatCode(head.fields.tnved)}</code></td>
        <td className="bt-ntin">
          {ntin?.kind === 'codes' ? <span className="bt-codes">
            <span onClick={stop}><CopyColumn label={`NTIN строк ${rowNumbers(item.rows.map((row) => row.sourceRow))}`}
              text={() => ntinColumn(item.rows).join('\n')} html={() => excelCodeColumnHtml(ntinColumn(item.rows))} /></span>
            {ntin.count} {plural(ntin.count, 'код', 'кода', 'кодов')}
          </span>
            : ntin?.kind === 'waiting' ? <><span className="bt-line bt-info">Ждём ответ НКТ</span><span className="bt-sub">{requestsCount(ntin.count)}</span></>
            : <span className="dir-none">—</span>}
        </td>
        <td className="bt-status">{done ? <span className="bt-muted">{requestsCount(requests)}</span> : <StateDot state={groupState(item.rows)} />}</td>
        {extras.map((column) => <td key={column.key}><span className="bt-line" title={columnText[column.key](head)}>{columnText[column.key](head)}</span></td>)}
      </tr>,
      ...open ? item.rows.map((row) => single(row, true, !shared, mixedOktru(item.rows))) : [],
    ]
  }

  return <>
    <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
      <table className="sheet dir-table tall bt-table" style={{ '--bt-min-width': `${minWidth}px` } as CSSProperties}>
        <thead><tr>
          <th className="bt-check"><input type="checkbox" aria-label="Выбрать все строки" checked={allIds.length > 0 && allIds.every((id) => selected.has(id))}
            ref={(element) => { if (element) element.indeterminate = allIds.some((id) => selected.has(id)) && !allIds.every((id) => selected.has(id)) }}
            onChange={(event) => onSelect(allIds, event.target.checked)} /></th>
          <th className="bt-num">Стр.</th>
          <th className="bt-name-col">Наименование</th>
          <th className="bt-oktru">ОКТРУ</th>
          <th className="bt-tnved">ТН ВЭД</th>
          {/* Все NTIN партии столбцом — кнопкой в шапке готовой партии, здесь не дублируем. */}
          <th className="bt-ntin">NTIN</th>
          <th className="bt-status">{done ? 'Заявка в НКТ' : 'Статус'}</th>
          {extras.map((item) => <th key={item.key} style={{ width: columnWidth[item.key] }}>{item.label}</th>)}
        </tr></thead>
        <tbody>
          {rows.length === 0 ? <EmptyRow colSpan={colSpan}>{loading ? 'Загружаем…' : empty}</EmptyRow>
            : groups.flatMap((item) => item.rows.length > 1 ? group(item) : [single(item.rows[0], false, true)])}
        </tbody>
      </table>
    </div>
    {rows.length > 0 && <p className="dir-foot bt-foot">Строки идут в порядке инвойса. Одинаковые товары собраны в группы, группа с ошибкой раскрыта сама.</p>}
  </>
}

// Флажок строки или группы: щелчок по ячейке выбирает все её строки; часть выбрана — «неполный» флажок.
function CheckCell({ ids, selected, onSelect, label }: { ids: number[]; selected: Set<number>; onSelect: Props['onSelect']; label: string }) {
  const on = ids.filter((id) => selected.has(id)).length
  const all = on === ids.length
  return <td className="bt-check" onClick={quick(() => onSelect(ids, !all))}>
    <input type="checkbox" checked={all} readOnly aria-label={label} ref={(element) => { if (element) element.indeterminate = on > 0 && !all }} />
  </td>
}

// Статус точкой; tip — точный статус заявки НКТ.
function StateDot({ state, tip }: { state: RowState; tip?: string }) {
  const { label, tone } = stateLabels[state]
  return <span className={`status-dot ${tone}`} data-tip={tip}>{label}</span>
}

// ОКТРУ строки или группы (по первой строке): подтверждён с уверенностью ИИ или «проверьте» с быстрым подтверждением.
// Разные ОКТРУ в группе — серой подписью, подтверждение — у строк.
function OktruCell({ rows, props }: { rows: NctRow[]; props: Props }) {
  const { busy, running, confirm, done } = props
  const head = rows[0]
  if (rows.some((row) => row.oktruState === 'pending')) return <span className="bt-sub pulse">Подбор…</span>
  if (mixedOktru(rows)) return <span className="bt-line bt-muted">разные ОКТРУ</span>
  const name = head.oktruName || head.fields.oktru
  if (!name) return <span className="dir-none">—</span>
  const score = candidateScore(head.oktruCandidates.find((item) => item.code === head.fields.oktru))
  const unconfirmed = rows.some((row) => !row.oktruConfirmed)
  const ids = rows.filter((row) => !row.oktruConfirmed && row.fields.oktru && row.status === 'draft').map((row) => row.id)
  const key = `confirm-${head.id}`
  return <>
    <span className="bt-line" title={name}>{name}</span>
    {!done && (unconfirmed ? <>
      <span className="bt-sub"><span className="tag bt-warn">{score !== undefined ? `${score}%, проверьте` : 'проверьте'}</span></span>
      {ids.length > 0 && <Button variant="secondary" size="sm" className="bt-confirm" disabled={busy} loading={running === key}
        onClick={quick(() => confirm(ids, key))}>{rows.length > 1 ? `Подтвердить для ${ids.length}` : 'Подтвердить'}</Button>}
    </> : <span className="bt-sub bt-ok"><CheckIcon size={14} />подтверждён{score !== undefined && `, ${score}%`}</span>)}
  </>
}

// NTIN строки: код с копированием и ссылкой на свою карточку; взятый у другой строки — серым со ссылкой «из стр. N».
// Готов к публикации — быстрая кнопка «Опубликовать» (без вопроса, как раньше в таблице).
function NtinCell({ row, from, onGoTo, props }: { row: NctRow; from?: number; onGoTo: (sourceRow: number) => void; props: Props }) {
  const { done, busy, running, act } = props
  if (!row.ntin) {
    const state = rowState(row), key = `publish-${row.id}`
    if (state === 'publish') return <Button variant="secondary" size="sm" disabled={busy} loading={running === key}
      onClick={quick(() => act(null, () => nctApi.publish(row.id), key))}>Опубликовать</Button>
    if (state !== 'nkt') return <span className="dir-none">—</span>
    return <><span className="bt-line bt-info">Ждём ответ НКТ</span>{row.requestId !== null && <span className="bt-sub">заявка {row.requestId}</span>}</>
  }
  return <>
    <span className="bt-codes">
      <CopyCode code={row.ntin} className={from !== undefined ? 'bt-muted' : undefined} />
      {row.productUrl && <a className="bt-ext" href={row.productUrl} target="_blank" rel="noreferrer" aria-label="Открыть карточку в НКТ" data-tip="Карточка в НКТ"
        onClick={stop}><ExternalIcon size={14} /></a>}
    </span>
    {from ? <button type="button" className="button-link bt-from" onClick={quick(() => onGoTo(from))}>из стр. {from}</button>
      : from === 0 ? <span className="bt-sub">готовая карточка НКТ</span>
      : !done && row.requestId !== null && <span className="bt-sub">заявка {row.requestId}</span>}
  </>
}

// Ошибка НКТ под наименованием: текст и быстрые решения («Заполнить», «Взять этот NTIN» / «Создать новую карточку»).
function IssueBlock({ issue, row, count, props }: { issue: RowIssue; row: NctRow; count: number; props: Props }) {
  const { busy, running, act, onOpen } = props
  const text = issueText(issue, count)
  if (issue.kind !== 'duplicate') return <div className="bt-issue">
    <AlertIcon size={16} />
    <p title={text}>{text}</p>
    {issue.kind === 'remark' && fillable(issue.code)
      ? <Button variant="danger-solid" size="sm" onClick={quick(() => onOpen(row.id, issue.code))}>Заполнить</Button>
      : <Button variant="secondary" size="sm" onClick={quick(() => onOpen(row.id))}>Подробнее</Button>}
  </div>
  const { ntin } = issue.duplicate
  const useKey = `use-${row.id}-${ntin}`, continueKey = `continue-${row.id}`
  return <div className="bt-issue">
    <AlertIcon size={16} />
    <div className="bt-issue-body">
      <p title={text}>{text}</p>
      <div className="bt-issue-actions">
        <Button variant="secondary" size="sm" disabled={busy || !ntin} loading={running === useKey}
          onClick={quick(() => act({ title: `Использовать существующую карточку ${ntin}? Новая карточка не будет создана.`, action: 'Использовать' },
            () => nctApi.decide(row.id, 'USE_EXISTING', ntin), useKey))}>Взять этот NTIN</Button>
        <Button variant="link" size="sm" disabled={busy} loading={running === continueKey}
          onClick={quick(() => act({ title: 'Продолжить модерацию с новой карточкой?', action: 'Продолжить' }, () => nctApi.decide(row.id, 'CONTINUE'), continueKey))}>
          Создать новую карточку</Button>
        {issue.total > 1 && <Button variant="link" size="sm" onClick={quick(() => onOpen(row.id))}>все похожие ({issue.total})</Button>}
      </div>
    </div>
  </div>
}
