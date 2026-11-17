import { useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { IconButton } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { BookIcon, TrashIcon, UploadIcon } from '@/shared/components/icons'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { formatRuDate } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, paths } from '@/shared/router/router'
import { isAdmin, User } from '@/shared/types/user'
import { InvoiceImport } from './InvoiceImport'
import { NctBatchSummary, nctApi } from './nctApi'
import { batchState, deleteBatchQuestion } from './nct'
import { SettingsDrawer } from './SettingsDrawer'
import '@/shared/styles/list-page.css'
import './nct.css'

// «Получение NTIN»: партии-инвойсы с ходом работы и загрузка нового инвойса.
export function NctPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [items, setItems] = useState<NctBatchSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const ask = useConfirm()
  // Партия, которая удаляется сейчас: её корзина показывает спиннер, остальные недоступны.
  const [removing, setRemoving] = useState(0)
  const admin = isAdmin(user)

  const remove = async (item: NctBatchSummary) => {
    if (!(await ask(deleteBatchQuestion(item.invoiceNumber || item.name, item.sent, item.completed)))) return
    setRemoving(item.id); setError('')
    try {
      await nctApi.removeBatch(item.id)
      setItems((list) => list.filter((other) => other.id !== item.id))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRemoving(0)
    }
  }

  useEffect(() => {
    let active = true
    nctApi.batches()
      .then((list) => { if (active) { setItems(list); if (list.length === 0) setImporting(true) } })
      .catch((reason) => { if (active) setError(errorMessage(reason)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="nct" onLogout={onLogout} />
    <section className="directory-page nct-page">
      <PageHead title={importing ? 'Новая партия' : 'Получение NTIN'} count={!importing && items.length > 0 ? items.length : undefined}
        back={importing && items.length > 0 ? <BackLink onClick={() => setImporting(false)}>Назад к партиям</BackLink> : undefined}
        subtitle={importing ? 'Инвойс поставщика → заявки на карточки товаров в Национальном каталоге товаров: одна строка — одна заявка.'
          : 'Заявки на карточки товаров в Национальном каталоге товаров по инвойсу и полученные коды NTIN.'}
        actions={<>
          <button type="button" className="secondary with-icon" onClick={() => setSettingsOpen(true)}><BookIcon />Справочники и настройки</button>
          {!importing && <button type="button" className="with-icon" onClick={() => setImporting(true)}><UploadIcon />Загрузить инвойс</button>}
        </>} />
      {error && <Alert>{error}</Alert>}
      {importing ? <InvoiceImport onCreated={(id) => navigate(paths.nct(id))} />
        : <section className="card nct-card nct-list" aria-label="Партии">
          <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
            <table className="sheet dir-table tall nct-batches">
              <thead><tr>
                <th>Инвойс</th>
                <th className="nct-progress-col">Ход работы</th>
                <th className="nct-attention-col">Статус</th>
                <th className="nct-who-col">Загрузил</th>
                <th className="nct-del-col" aria-label="Удаление" />
              </tr></thead>
              <tbody>
                {items.length === 0 ? <EmptyRow colSpan={5}>{loading ? 'Загружаем…' : 'Партий пока нет.'}</EmptyRow>
                  : items.map((item) => <tr key={item.id} onClick={() => navigate(paths.nct(item.id))}>
                    <td>
                      <Link className="nct-batch-name" href={paths.nct(item.id)} onClick={(event) => event.stopPropagation()}>{item.invoiceNumber || item.name}</Link>
                      <span className="nct-sub">{item.rows} {plural(item.rows, 'строка', 'строки', 'строк')}{item.company && <> · {item.company}</>}</span>
                    </td>
                    <td className="nct-progress-col"><Progress item={item} /></td>
                    <td className="nct-attention-col"><BatchState item={item} /></td>
                    <td className="nct-who-col"><span>{item.createdByName || '—'}</span><span className="nct-sub"><time dateTime={item.createdAt}>{formatRuDate(item.createdAt.slice(0, 10))}</time></span></td>
                    {/* Партию без отправленных заявок удаляет любой сотрудник раздела, отправленную — только администратор (сервер проверяет то же). */}
                    <td className="nct-del-col">{(admin || item.sent === 0) && <IconButton tone="ghost" size="sm" className="danger" label="Удалить партию"
                      disabled={removing !== 0} loading={removing === item.id || undefined}
                      onClick={(event) => { event.stopPropagation(); void remove(item) }}><TrashIcon size={16} /></IconButton>}</td>
                  </tr>)}
              </tbody>
            </table>
          </div>
        </section>}
    </section>
    {settingsOpen && <SettingsDrawer canEdit={isAdmin(user)} onClose={() => setSettingsOpen(false)} />}
  </main>
}

// Ход работы партии: три шага подряд (ОКТРУ подтверждён → отправлено → NTIN), у каждого своя доля строк.
function Progress({ item }: { item: NctBatchSummary }) {
  const stages: [string, number][] = [['ОКТРУ', item.confirmed], ['Отправлено', item.sent], ['NTIN', item.completed]]
  return <ol className="nct-progress">
    {stages.map(([label, value]) => <li key={label} className={item.rows > 0 && value >= item.rows ? 'full' : undefined}>
      <ProgressBar value={Math.min(value, item.rows)} max={item.rows} label={`${label}: ${value} из ${item.rows}`} />
      <span>{label} <b>{value}</b>/{item.rows}</span>
    </li>)}
  </ol>
}

function BatchState({ item }: { item: NctBatchSummary }) {
  const state = batchState(item)
  return <span className={`status-dot ${state.tone}`}>
    {state.label}{state.count !== undefined && ` · ${state.count} ${plural(state.count, 'строка', 'строки', 'строк')}`}
  </span>
}
