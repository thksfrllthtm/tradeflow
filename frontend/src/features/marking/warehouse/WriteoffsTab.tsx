import { Fragment, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { DownloadIcon } from '@/shared/components/icons'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { paths } from '@/shared/router/router'
import { createdText } from '../MarkingListPage'
import { OpenCell, toggled } from '../PlaceList'
import { codesText, dateText, rowsText } from '../stock/stockModel'
import { DASH, Tab, WarehouseTable, dayText } from './parts'
import { Loaded } from './useLoaded'
import { InsteadState, Writeoff, WriteoffReason, warehouseApi } from './warehouseApi'

export const REASONS: Record<WriteoffReason, { title: string; tone: string; note: string }> = {
  edit: { title: 'Правка строки', tone: 'warn', note: 'просил клиент' },
  stage: { title: 'Статус «Получена» снят', tone: 'warn', note: 'снял сотрудник' },
  deleted: { title: 'Заказ удалён', tone: 'error', note: '' },
  unknown: { title: 'Причина не записана', tone: '', note: '' },
}
// Что со строкой теперь; остального (none, gone) — «—».
const INSTEAD: Partial<Record<InsteadState, { title: string; tone: string }>> = {
  issued: { title: 'Выданы новые', tone: 'ok' },
  moderation: { title: 'На модерации', tone: 'info' },
  open: { title: 'Ждём клиента', tone: 'warn' },
}
const WIDTHS = [3, 9, 10, 24, 17, 8, 9, 11, 9]
const PAYERS: { value: 'client' | 'ours'; label: string }[] = [{ value: 'client', label: 'Клиент' }, { value: 'ours', label: 'За наш счёт' }]

// Записи без события (id 0) различает место кода и время.
const keyOf = (row: Writeoff) => row.id ? String(row.id) : `${row.fileId}:${row.sourceRow}:${row.at}`

// «Списанные»: какие коды пропали, почему и кто за них платит. Строка раскрывается: что изменилось, плательщик, старые коды.
// onPaid — плательщик сменён: итоги месяца уже другие. onError — показать ошибку ('' — убрать): её держит страница, чтобы
// отказ сервера был виден и после ухода с вкладки; поэтому в тексте — что именно не удалось.
export function WriteoffsTab({ loaded, onPaid, onError: setError }: { loaded: Loaded<Writeoff[]>; onPaid: () => void; onError: (message: string) => void }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  // id списания, у которого сейчас меняют плательщика или скачивают коды (0 — нет).
  const [paying, setPaying] = useState(0)
  const [downloading, setDownloading] = useState(0)
  const now = new Date()

  const setOurs = (id: number, ours: boolean) => loaded.update((rows) => rows.map((row) => row.id === id ? { ...row, ours } : row))

  // Новое значение видно сразу; сервер отказал — возвращается прежнее.
  async function pay(row: Writeoff, ours: boolean) {
    if (paying || row.ours === ours) return
    setPaying(row.id); setError(''); setOurs(row.id, ours)
    try {
      await warehouseApi.setOurs(row.id, ours)
      onPaid()
    } catch (reason) {
      setOurs(row.id, row.ours)
      setError(`Плательщик не сменён: ${errorMessage(reason)}`)
    }
    setPaying(0)
  }

  async function download(id: number) {
    setDownloading(id); setError('')
    try {
      await warehouseApi.downloadCodes(id)
    } catch (reason) {
      setError(`Коды не скачаны: ${errorMessage(reason)}`)
    }
    setDownloading(0)
  }

  return <Tab loaded={loaded}>{(rows) => <WarehouseTable label="Списанные" className="mkl-grouped" widths={WIDTHS} loading={loaded.loading}
      head={<>
        <th className="mkl-open-col" aria-label="Подробности" />
        <th>Когда</th>
        <th>Клиент</th>
        <th>Заказ и строка</th>
        <th>Почему списаны</th>
        <th className="mkw-num">Списано кодов</th>
        <th>Кто</th>
        <th>Взамен</th>
        <th>Кто платит</th>
      </>}>
      <tbody>
        {rows.length === 0 ? <EmptyRow colSpan={WIDTHS.length}>За этот месяц списаний нет</EmptyRow>
          : rows.map((row) => {
            const key = keyOf(row), open = opened.has(key)
            const toggle = () => setOpened(toggled(opened, key))
            const reason = REASONS[row.reason], instead = INSTEAD[row.instead.state]
            // Заказа (или строки) больше нет, а снимка нет — открывать нечего.
            const href = row.deletedId ? paths.markingDeleted(row.deletedId) : row.instead.state === 'gone' ? '' : paths.marking(row.fileId)
            const sub = row.reason === 'deleted' ? `весь заказ · ${rowsText(row.rowsCount)}` : [row.rowNo ? `строка ${row.rowNo}` : '', row.title].filter(Boolean).join(' · ')
            return <Fragment key={key}>
              <tr onClick={toggle}>
                <OpenCell label={`Подробности списания: ${row.fileName}${sub && `, ${sub}`}`} open={open} onToggle={toggle} />
                <td className="mkw-date">{createdText(row.at, now)}</td>
                <td>{row.client || DASH}</td>
                <td>
                  {href ? <Link className="mkl-name" href={href} onClick={(event) => event.stopPropagation()}>{row.fileName}</Link> : <span className="mkw-name">{row.fileName || '—'}</span>}
                  {sub && <span className="mkl-sub">{sub}</span>}
                </td>
                <td><span className={`badge ${reason.tone}`}>{reason.title}</span>{reason.note && <span className="mkl-sub">{reason.note}</span>}</td>
                <td className="mkw-num mkw-written">{formatRuNumber(row.codes)}</td>
                <td>{row.by || DASH}</td>
                <td>
                  {instead ? <span className={`badge ${instead.tone}`}>{instead.title}</span>
                    : row.deletedId ? <Link className="mkw-link" href={paths.markingDeleted(row.deletedId)} onClick={(event) => event.stopPropagation()}>Открыть заказ</Link> : DASH}
                  {row.instead.state === 'issued' && <span className="mkl-sub">{[codesText(row.instead.codes), row.instead.at && dayText(row.instead.at, now)].filter(Boolean).join(', ')}</span>}
                </td>
                <td><span className={row.ours ? 'badge info' : 'badge'}>{row.ours ? 'За наш счёт' : 'Клиент'}</span></td>
              </tr>
              {open && <tr className="mkl-details"><td colSpan={WIDTHS.length}><div className={row.fields.length > 0 ? 'mkw-details split' : 'mkw-details'}>
                {/* Строки или заказа больше нет — сравнивать не с чем: только какой строка была. */}
                {row.fields.length > 0 && (row.instead.state === 'gone' ? <div>
                  <h2 className="mkw-caption">Строка{row.rowNo ? ` ${row.rowNo}` : ''} до списания</h2>
                  <div className="mkl-lines"><table aria-label="Строка до списания">
                    <thead><tr><th>Поле</th><th>Было</th></tr></thead>
                    <tbody>{row.fields.map((field) => <tr key={field.label}><td>{field.label}</td><td>{field.before || DASH}</td></tr>)}</tbody>
                  </table></div>
                </div> : <div>
                  <h2 className="mkw-caption">Что изменилось в строке{row.rowNo ? ` ${row.rowNo}` : ''}</h2>
                  <div className="mkl-lines"><table aria-label="Что изменилось в строке">
                    <thead><tr><th>Поле</th><th>Было</th><th>Стало</th></tr></thead>
                    <tbody>{row.fields.map((field) => <tr key={field.label} className={field.changed ? 'mkw-changed' : undefined}>
                      <td>{field.label}</td><td>{field.before || DASH}</td><td>{field.after || DASH}</td>
                    </tr>)}</tbody>
                  </table></div>
                </div>)}
                <div>
                  <h2 className="mkw-caption">Старые коды</h2>
                  <p>{codesText(row.codes)}{row.issuedAt && `, выданы ${dateText(row.issuedAt)}`}</p>
                  <p>Списаны {dateText(row.at)} в {formatRuTime(new Date(row.at))}</p>
                  {row.id > 0 && <>
                    <div className="mkw-payer">
                      <span>Кто платит за эти коды</span>
                      <Segmented role="radiogroup" label="Кто платит за эти коды" options={PAYERS} value={row.ours ? 'ours' : 'client'} onChange={(value) => void pay(row, value === 'ours')} />
                    </div>
                    <Button variant="secondary" size="sm" icon={<DownloadIcon size={14} />} loading={downloading === row.id} disabled={downloading !== 0} onClick={() => void download(row.id)}>Скачать списанные коды</Button>
                  </>}
                </div>
              </div></td></tr>}
            </Fragment>
          })}
      </tbody>
  </WarehouseTable>}</Tab>
}
