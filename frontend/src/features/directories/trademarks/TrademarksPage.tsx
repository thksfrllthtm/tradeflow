import { useEffect, useState } from 'react'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { errorMessage } from '@/shared/lib/errorMessage'
import { Alert } from '@/shared/components/Alert/Alert'
import { formatDisplayNumber } from '@/shared/lib/formatDisplayNumber'
import { formatRuDate } from '@/shared/lib/dates'
import { useDebouncedValue } from '@/shared/hooks/useDebouncedValue'
import { shortHolder, TrademarkItem, trademarkLogoUrl, trademarksApi, TrademarkSummary } from '@/shared/trademarks/trademarks'
import { isAdmin, User } from '@/shared/types/user'
import '@/shared/styles/list-page.css'
import '../components/DirectoryTransfer.css'
import '../riskIndicators/RiskIndicatorsPanel.css'
import './TrademarksPage.css'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { TableMore } from '@/shared/components/TableMore/TableMore'

// «ТРОИС» — таможенный реестр объектов интеллектуальной собственности КГД. Список и поиск видят все;
// файл реестра администратор загружает на странице «Обновление данных». Логотипы без текста подписывает ИИ в фоне
// (по ним ищутся бренды в наименованиях), неверную подпись администратор исправляет здесь.
export function TrademarksPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const admin = isAdmin(user)
  const [summary, setSummary] = useState<TrademarkSummary | null>(null)
  const [items, setItems] = useState<TrademarkItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const [unnamed, setUnnamed] = useState(false)
  const [error, setError] = useState('')
  const search = useDebouncedValue(query, 300)

  useEffect(() => {
    let active = true
    trademarksApi.list(search, unnamed, page).then((body) => {
      if (!active) return
      setSummary(body.summary)
      setTotal(body.total)
      setItems((current) => page > 0 ? [...current, ...body.items] : body.items)
    }).catch((reason) => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [search, unnamed, page])

  async function saveLogoName(item: TrademarkItem, name: string) {
    if (name.trim() === item.logoName) return
    setError('')
    try {
      await trademarksApi.setLogoName(item.regNo, name)
      setItems((current) => current.map((other) => other.regNo === item.regNo ? { ...other, logoName: name.trim(), logoNameSource: name.trim() ? 'admin' : '' } : other))
    } catch (reason) { setError(errorMessage(reason)) }
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="trademarks" onLogout={onLogout} />
    <section className="directory-page tm-page">
      <PageHead title="ТРОИС — таможенный реестр объектов интеллектуальной собственности"
        subtitle={summary?.importedAt
            ? <>Реестр КГД · загружено <time dateTime={summary.importedAt}>{formatRuDate(summary.importedAt.slice(0, 10))}</time>{summary.importedByName && `, ${summary.importedByName}`}{summary.logos > 0 && <> · логотипов подписано ИИ {formatDisplayNumber(summary.logosRead)} из {formatDisplayNumber(summary.logos)}</>}</>
            : 'Товарные знаки под защитой таможни РК.'} />
      {error && <Alert>{error}</Alert>}
      {summary && summary.total === 0 ? <p className="sir-empty">Реестр ещё не загружен: администратор загружает его на странице «Обновление данных».</p> : <>
        <div className="tm-filters">
          <SearchField value={query} onChange={(value) => { setQuery(value); setPage(0) }} placeholder="Знак, номер или правообладатель" label="Поиск по реестру" />
          <label><input type="checkbox" checked={unnamed} onChange={(event) => { setUnnamed(event.target.checked); setPage(0) }} /> Логотипы без надписи</label>
          <span>{formatDisplayNumber(total)} найдено</span>
        </div>
        <div className="dir-table-wrap">
          <table className="sheet dir-table tm-table">
            <thead><tr><th>Знак</th><th>Номер</th><th>Товары</th><th>Правообладатель</th><th>Защита до</th></tr></thead>
            <tbody>{items.length === 0 && (search || unnamed) && <EmptyRow colSpan={5} />}{items.map((item) => <tr key={item.regNo}>
              <td className="tm-mark">
                {item.hasLogo && <img src={trademarkLogoUrl(item.regNo)} alt={item.name || item.logoName || 'Логотип'} loading="lazy" />}
                {item.name ? <b>{item.name}</b> : item.hasLogo && (admin
                  ? <input className="sm" key={item.logoName} defaultValue={item.logoName} placeholder={item.logoRead ? 'ИИ не прочитал — впишите' : 'ждёт ИИ — или впишите'} aria-label={`Надпись логотипа ${item.regNo}`}
                    onBlur={(event) => void saveLogoName(item, event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
                  : <b>{item.logoName || '—'}</b>)}
                {!item.name && item.logoName && <small>{item.logoNameSource === 'admin' ? 'подписано вручную' : 'прочитано ИИ'}</small>}
                {item.logoPicture && <small>рисунок: {item.logoPicture}</small>}
              </td>
              <td>{item.regNo}</td>
              <td className="tm-goods">{item.goods}</td>
              <td>{shortHolder(item.holder)}</td>
              <td>{item.protectedUntil ? <time dateTime={item.protectedUntil.slice(0, 10)}>{formatRuDate(item.protectedUntil)}</time> : '—'}</td>
            </tr>)}</tbody>
          </table>
          {items.length < total && <TableMore shown={items.length} total={total} onMore={() => setPage(page + 1)} />}
        </div>
      </>}
    </section>
  </main>
}
