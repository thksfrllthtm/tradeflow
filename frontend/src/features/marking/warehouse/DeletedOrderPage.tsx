import { useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { DownloadIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { codesText, dateText, dateTimeText, rowsText } from '../stock/stockModel'
import { DELETED_STAGES } from './DeletedTab'
import { DASH, Facts, LoadError, WarehouseTable } from './parts'
import { useLoaded } from './useLoaded'
import { DeletedLine, DeletedOrderFull, warehouseApi } from './warehouseApi'
import '@/shared/styles/list-page.css'
import '../MarkingListPage.css'
import './WarehousePage.css'

// Статус строки при удалении — слова и цвета те же, что у строк заказа (rowStage).
const LINE_STAGES: Record<Exclude<DeletedLine['stage'], ''>, { title: string; tone: string }> = {
  received: { title: 'Получена', tone: 'ok' },
  processing: { title: 'На обработке', tone: 'info' },
  rejected: { title: 'Отклонена', tone: 'error' },
}

// Удалённый заказ: каким он был перед удалением. Только чтение.
export function DeletedOrderPage({ user, deletedId, onLogout }: { user: User; deletedId: number; onLogout: () => void }) {
  const { data: order, error, loading, reload } = useLoaded(() => warehouseApi.deletedOrder(deletedId), String(deletedId))
  const missing = (error as { status?: number } | null)?.status === 404
  // Назад — в список того месяца, когда заказ удалили.
  const at = order && new Date(order.deletedAt)
  const month = at ? `&month=${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}` : ''
  const back = <BackLink href={`${paths.markingWarehouse}?tab=deleted${month}`}>Склад маркировок</BackLink>

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mkl-page">
      <PageHead back={back} title={order ? <>{order.name}<span className="badge error">Удалён</span></> : missing ? 'Заказ не найден' : 'Удалённый заказ'} />
      {order ? <Order order={order} /> : loading ? <p className="loading-text">Загружаем…</p> : !missing && <LoadError error={error} onRetry={reload} />}
    </section>
  </main>
}

function Order({ order }: { order: DeletedOrderFull }) {
  // Пары — отдельным столбцом, числом.
  const fields = order.fields.filter((field) => field.key !== 'totalPairs')
  const sum = (pick: (line: DeletedLine) => number) => formatRuNumber(order.lines.reduce((total, line) => total + pick(line), 0))
  const [downloading, setDownloading] = useState(false)
  const [failed, setFailed] = useState('')

  async function download(id: number) {
    setDownloading(true); setFailed('')
    try {
      await warehouseApi.downloadCodes(id)
    } catch (reason) {
      setFailed(errorMessage(reason))
    }
    setDownloading(false)
  }

  return <>
    {failed && <Alert onClose={() => setFailed('')}>{failed}</Alert>}
    <Alert action={order.writeoffId ? <Button variant="secondary" size="sm" icon={<DownloadIcon size={14} />} loading={downloading} onClick={() => void download(order.writeoffId!)}>Скачать списанные коды</Button> : undefined}>
      <div>Заказ удалён {dateTimeText(order.deletedAt)}{order.deletedBy && ` — ${order.deletedBy}`}</div>
      <div className="mkw-note">{order.codes > 0 && `Списано ${codesText(order.codes)}. `}Заказ виден только администратору, изменить его нельзя.</div>
    </Alert>
    <Facts className="inline" items={[
      ['Клиент', order.client],
      ['Импортёр', order.importer],
      ['Автор', order.author],
      ['Лист', order.sheet],
      ['Создан', dateText(order.createdAt)],
      ['Отправлен', order.sentAt && dateText(order.sentAt)],
      ['Строк', formatRuNumber(order.rows)],
      ['Кодов', formatRuNumber(order.codes)],
      ['Этап', DELETED_STAGES[order.stage].title],
    ]} />
    <WarehouseTable label="Строки заказа" className="mkw-still mkw-order" head={<>
      <th className="mkl-num-col">№</th>
      {fields.map((field) => <th key={field.key}>{field.label}</th>)}
      <th className="mkw-num">Пар</th>
      <th>Статус при удалении</th>
      <th className="mkw-num">Кодов списано</th>
    </>}>
      <tbody>
        {order.lines.length === 0 ? <EmptyRow colSpan={fields.length + 4}>Строк в заказе не было</EmptyRow>
          : order.lines.map((line) => <tr key={line.no}>
            <td className="mkl-num-col">{line.no}</td>
            {fields.map((field) => <td key={field.key}>{line.values[field.key] || DASH}</td>)}
            <td className="mkw-num">{formatRuNumber(line.pairs)}</td>
            <td>{line.stage ? <span className={`badge ${LINE_STAGES[line.stage].tone}`}>{line.stage === 'received' && line.applied ? 'Коды нанесены' : LINE_STAGES[line.stage].title}</span> : DASH}
              {line.stageNote && <span className="mkl-sub">{line.stageNote}</span>}</td>
            <td className={line.marks > 0 ? 'mkw-num mkw-written' : 'mkw-num dir-none'}>{formatRuNumber(line.marks)}</td>
          </tr>)}
      </tbody>
      {order.lines.length > 0 && <tfoot><tr>
        <td colSpan={fields.length + 1}>Итого: {rowsText(order.lines.length)}</td>
        <td className="mkw-num">{sum((line) => line.pairs)}</td>
        <td />
        <td className="mkw-num mkw-written">{sum((line) => line.marks)}</td>
      </tr></tfoot>}
    </WarehouseTable>
  </>
}
