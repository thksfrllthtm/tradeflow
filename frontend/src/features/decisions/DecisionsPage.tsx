import { useEffect, useState } from 'react'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { AlertIcon, InfoIcon, PlusIcon } from '@/shared/components/icons'
import { useDebouncedValue } from '@/shared/hooks/useDebouncedValue'
import { errorMessage } from '@/shared/lib/errorMessage'
import { Alert } from '@/shared/components/Alert/Alert'
import { Toast } from '@/shared/components/Toast/Toast'
import { plural } from '@/shared/lib/plural'
import { isAdmin, User } from '@/shared/types/user'
import { formatRuDate } from '@/shared/lib/dates'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { EmptyRow, NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { TableMore } from '@/shared/components/TableMore/TableMore'
import { DecisionStats, decisionSourceLabels, decisionsApi } from './decisionsApi'
import { DecisionDrawer } from './DecisionDrawer'
import { DecisionImport } from './DecisionImport'
import { DecisionManual } from './DecisionManual'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { CopyButton } from '@/shared/components/CopyCode/CopyButton'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import '@/shared/styles/list-page.css'
import './decisions.css'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { formatCode } from '@/shared/tnved/codes'
import { CodeDecision, decisionStatusLabels, decisionStatusTones } from '@/shared/tnved/decisions'

const pageSize = 50
type Filter = '' | 'pending' | 'verified' | 'rejected' | 'agentWrong'
const filters: { value: Filter; label: string }[] = [
  { value: '', label: 'Все' }, { value: 'pending', label: 'Ждут проверки' }, { value: 'verified', label: 'Проверено' },
  { value: 'rejected', label: 'Отклонено' }, { value: 'agentWrong', label: 'ИИ ошибся' },
]

function initialFilter(): Filter {
  const value = new URLSearchParams(window.location.search).get('status')
  return filters.some((item) => item.value === value) ? value as Filter : ''
}

// База решений «товар из инвойса → код ТН ВЭД»: на неё опирается ИИ-агент при подборе кода.
// Записи «Не проверено» приходят из подбора и от сотрудников; администратор проверяет их,
// исправляет код (отмечается, что ИИ ошибся) и импортирует старые инвойсы с правильными кодами.
export function DecisionsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const admin = isAdmin(user)
  const [query, setQuery] = useState('')
  const search = useDebouncedValue(query.trim(), 300)
  const [filter, setFilter] = useState<Filter>(initialFilter)
  const [items, setItems] = useState<CodeDecision[]>([])
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState<DecisionStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [openId, setOpenId] = useState<number | null>(() => Number(new URLSearchParams(window.location.search).get('id')) || null)
  const [importOpen, setImportOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  // Выбор строк для удаления (только администратор); сбрасывается при каждой загрузке списка.
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [removing, setRemoving] = useState(false)
  const confirm = useConfirm()
  // Фото записи: сразу миниатюра, следом — полные фото (в списке их нет, только в карточке записи).
  const [photos, setPhotos] = useState<string[] | null>(null)
  async function openPhotos(item: CodeDecision) {
    setPhotos([item.thumb])
    try {
      const full = await decisionsApi.get(item.id)
      if (full.photos.length) setPhotos((current) => current && current[0] === item.thumb ? full.photos : current)
    } catch {
      // Полные фото не загрузились — остаётся миниатюра.
    }
  }

  const params = () => ({ q: search, status: filter === 'agentWrong' ? '' : filter, agentWrong: filter === 'agentWrong' })
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setSelected(new Set())
    decisionsApi.list({ ...params(), offset: 0, limit: pageSize })
      .then((page) => { if (active) { setItems(page.items); setTotal(page.total); setStats(page.stats) } })
      .catch((reason) => { if (active) setError(errorMessage(reason)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, filter, refreshKey])

  async function loadMore() {
    try {
      const page = await decisionsApi.list({ ...params(), offset: items.length, limit: pageSize })
      setItems((current) => [...current, ...page.items]); setTotal(page.total)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  function toggle(id: number) {
    setSelected((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  async function removeSelected() {
    const count = selected.size
    if (!await confirm({ title: `Удалить ${count} ${plural(count, 'запись', 'записи', 'записей')} из базы решений?`, action: 'Удалить', danger: true })) return
    setRemoving(true)
    try {
      const { deleted } = await decisionsApi.removeMany([...selected])
      setNotice(`Удалено ${deleted} ${plural(deleted, 'запись', 'записи', 'записей')}`)
      setSelected(new Set()); setRefreshKey((key) => key + 1)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRemoving(false)
    }
  }

  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))
  const counts: Partial<Record<Filter, number>> = stats ? { '': stats.pending + stats.verified + stats.rejected, pending: stats.pending, verified: stats.verified, rejected: stats.rejected } : {}
  // Как этапы 2–3 сметы: страница во всю ширину, таблица — карточка до низа окна со своей прокруткой; сверху в
  // карточке — поиск, вкладки статуса со счётчиками, точность ИИ и кнопки; строки — в одну линию.
  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="decisions" onLogout={onLogout} />
    <section className="directory-page dc-page">
      <PageHead title="База решений" subtitle="Проверенные примеры «товар из инвойса → код ТН ВЭД» с фото и обоснованием. На них опирается ИИ при подборе кода."
        actions={admin && <>
          <button type="button" className="secondary" onClick={() => setImportOpen(true)}>Импорт базы из Excel</button>
          <button type="button" className="with-icon" onClick={() => setManualOpen(true)}><PlusIcon />Добавить вручную</button>
        </>} />
      {notice && <Toast tone="ok" onClose={() => setNotice('')}>{notice}</Toast>}
      {error && <Alert>{error}</Alert>}
      <section className="card dc-card" aria-label="Решения">
        <div className="dc-filterbar">
          <SearchField className="dc-search" value={query} onChange={setQuery} placeholder="Наименование или код" label="Поиск по базе решений" />
          <Segmented className="dc-tabs" role="radiogroup" label="Статус" value={filter} onChange={setFilter}
            options={filters.map((item) => ({ ...item, count: counts[item.value] }))} />
          {admin && selected.size > 0 && <Button variant="danger" className="dc-remove-selected" onClick={() => void removeSelected()} loading={removing}>Удалить выбранные ({selected.size})</Button>}
        </div>
        <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
          <table className="sheet sheet-rownum dir-table dc-table">
            <thead><tr>
              {admin && <th className="dc-check-col"><input type="checkbox" aria-label="Выбрать все загруженные записи" checked={allSelected}
                ref={(element) => { if (element) element.indeterminate = selected.size > 0 && !allSelected }}
                onChange={(event) => setSelected(event.target.checked ? new Set(items.map((item) => item.id)) : new Set())} /></th>}
              <th className="dc-photo-col">Фото</th><th>Наименование</th><th className="dc-code-col">Код ТН ВЭД</th><th className="dc-price-col">Цена за 1 шт</th><th className="dc-status-col">Статус</th>
              <th className="dc-source-col">Источник</th><th className="dc-by-col">Добавил</th><th className="dc-date-col">Дата</th>
            </tr></thead>
            <tbody>
              {items.length === 0 ? <EmptyRow colSpan={admin ? 9 : 8}>{loading ? 'Загружаем…' : search || filter ? NOTHING_FOUND : 'База пока пустая. Записи появятся из подбора кода ИИ (кнопка «ИИ» в строке сметы)' + (admin ? ' или из импорта старого инвойса.' : '.')}</EmptyRow>
                : items.map((item) => {
                  const name = item.finalName || item.invoiceName || item.supplierName
                  return <tr key={item.id} onClick={() => setOpenId(item.id)} tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter') setOpenId(item.id) }}>
                    {admin && <td className="dc-check-col" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                      <input type="checkbox" aria-label={`Выбрать: ${name || formatCode(item.code)}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
                    </td>}
                    <td className="dc-photo-col">{item.thumb
                      ? <button type="button" className="dc-thumb" data-tip="Открыть фото" aria-label="Открыть фото" onClick={(event) => { event.stopPropagation(); void openPhotos(item) }}><img src={item.thumb} alt="" /></button>
                      : <span className="dc-nophoto" aria-hidden="true" />}</td>
                    <td className="dc-names" title={name}>{name ? <span className="dc-name"><CopyButton text={name} label="наименование" /><span className="dc-name-text">{name}</span></span> : <span className="dir-none">—</span>}</td>
                    <td className="dc-code-col"><CopyCode code={item.code} />{!item.nomenclature && <span className="dc-warn" title="Кода нет в номенклатуре ЕАЭС" role="img" aria-label="Кода нет в номенклатуре ЕАЭС"><AlertIcon size={14} /></span>}</td>
                    <td className="dc-price-col">{item.unitPriceUsd ? <><CopyCode code={item.unitPriceUsd.replace('.', ',')} number /> USD</> : <span className="dir-none">—</span>}</td>
                    <td className="dc-status-col">
                      <span className={`status-dot ${decisionStatusTones[item.status]} dc-status ${item.status}`}>{decisionStatusLabels[item.status]}</span>
                      {item.agentCorrect === false && <span className="tag dc-ai bad" title={`ИИ ошибся: предлагал ${formatCode(item.agentCode)}`}>ИИ</span>}
                      {item.agentCorrect === true && <span className="tag dc-ai ok" title="ИИ подобрал этот код верно">ИИ</span>}
                    </td>
                    <td className="dc-source-col">{decisionSourceLabels[item.source]}</td>
                    <td className="dc-by-col">{item.createdByName || <span className="dir-none">—</span>}</td>
                    <td className="dc-date-col">{formatRuDate(item.createdAt.slice(0, 10))}</td>
                  </tr>
                })}
            </tbody>
          </table>
        </div>
        {items.length < total && <TableMore shown={items.length} total={total} onMore={() => void loadMore()} />}
      </section>
      <p className="dc-disclaimer">
        <InfoIcon size={14} />
        <span>«Проверено» ставит администратор. Исправленный при проверке код отмечается «ИИ ошибся». Проверенное решение агент считает сильным доводом, а тот же товар находится сразу, без ИИ.</span>
      </p>
    </section>
    {photos && <PhotoLightbox photos={photos} startIndex={0} onClose={() => setPhotos(null)} />}
    {openId && <DecisionDrawer id={openId} admin={admin} onClose={() => setOpenId(null)} onChanged={() => setRefreshKey((key) => key + 1)} />}
    {manualOpen && <DecisionManual onClose={() => setManualOpen(false)} onAdded={() => { setNotice('Решение добавлено в базу'); setRefreshKey((key) => key + 1) }} />}
    {importOpen && <DecisionImport onClose={() => setImportOpen(false)} onImported={(created, skipped, replaced) => { setNotice(`${replaced ? 'База заменена: ' : 'В базу добавлено '}${created} ${plural(created, 'решение', 'решения', 'решений')}${skipped ? `, повторов пропущено: ${skipped}` : ''}`); setRefreshKey((key) => key + 1) }} />}
  </main>
}
