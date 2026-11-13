import { useEffect, useState } from 'react'
import { CheckIcon, ExternalIcon } from '@/shared/components/icons'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { errorMessage } from '@/shared/lib/errorMessage'
import { LegalActRow, MeasureRow, legalActsApi } from './legalActsApi'

const day = (value: string | null) => value ? new Date(value).toLocaleDateString('ru-RU') : ''
const spaced = (code: string) => [code.slice(0, 4), code.slice(4, 6), code.slice(6, 9), code.slice(9)].filter(Boolean).join(' ')
const digits = (value: string) => value.replace(/\s/g, '')
const isCode = (value: string) => /^\d+$/.test(digits(value))

const kindLabels: Record<string, string> = { list: 'перечень по кодам', law: 'общий акт', rules: 'правила', watch: 'для сведения' }
const measureLabels: Record<string, string> = {
  ban: 'запрет', vet: 'ветконтроль', phyto: 'фитоконтроль', license: 'лицензия', specific_goods: 'список 424', marking: 'маркировка',
  sanitary: 'санитарный контроль', cs: 'сертификат / декларация соответствия',
}
const scopeLabels: Record<string, string> = { import: 'ввоз', export: 'вывоз' }

// Строка перечня подходит под фильтр: код — строка на начало кода или глубже него (и предложенные новые коды),
// текст — в позиции, документе или цитате.
function rowMatches(row: MeasureRow, filter: string) {
  const value = filter.trim()
  if (!value) return true
  if (isCode(value)) {
    const code = digits(value)
    return [row.code, ...(row.suggestedCodes ?? [])].some((item) => code.startsWith(item) || item.startsWith(code))
  }
  const text = value.toLowerCase()
  return [row.itemText, row.docText, row.requiredDoc, row.quote, row.section].some((item) => item.toLowerCase().includes(text))
}

// Локальная база актов: акты, из которых «Документы для ввоза» в режиме local берут меры. Поиск — по коду ТН ВЭД
// (акты со строкой на этот код) или названию.
export function LocalActsTable({ acts, query, onOpen }: { acts: LegalActRow[] | null; query: string; onOpen: (act: LegalActRow) => void }) {
  return <table className="sheet dir-table dbase-table">
    <thead><tr><th className="c-title">Акт</th><th className="c-act-kind">Вид</th><th className="c-when c-date">Редакция</th><th className="c-rows">Строк</th></tr></thead>
    <tbody>
      {!acts ? <tr><td colSpan={4} className="dbase-empty">Загрузка…</td></tr>
        : acts.length === 0 ? <tr><td colSpan={4} className="dbase-empty">{isCode(query) ? 'Строк на этот код в актах нет.' : 'Актов не найдено.'}</td></tr>
        : acts.map((act) => <tr key={act.id} tabIndex={0} onClick={() => onOpen(act)} onKeyDown={(event) => { if (event.key === 'Enter') onOpen(act) }}>
          <td className="c-title"><span>{act.officialName || act.title}</span><small>{act.registryId} · {act.adiletCode}{act.officialName && act.title && ` · ${act.title}`}</small></td>
          <td className="c-act-kind"><span>{kindLabels[act.kind] ?? act.kind}{act.measureType && ` · ${measureLabels[act.measureType] ?? act.measureType}`}</span>
            <small>{scopeLabels[act.scope] ?? act.scope}{act.validFrom && ` · с ${day(act.validFrom)}`}{act.validTo && ` · до ${day(act.validTo)}${act.validToEstimated ? ' (расчётно)' : ''}`}</small></td>
          <td className="c-when c-date">{act.activeRevisionId ? day(act.revisionDate) || 'без даты' : <span className="alog-none">нет действующей</span>}</td>
          <td className="c-rows">{act.items > 0 ? act.items.toLocaleString('ru-RU') : <span className="alog-none">—</span>}{act.needsReview > 0 && <i className="badge warn" title="Код прошлой редакции ТН ВЭД или строка для проверки">проверить {act.needsReview}</i>}</td>
        </tr>)}
    </tbody>
  </table>
}

const shownRows = 300

export function LocalActPanel({ act, query, onClose }: { act: LegalActRow; query: string; onClose: () => void }) {
  const [view, setView] = useState<'rows' | 'text'>(act.items > 0 ? 'rows' : 'text')
  const [filter, setFilter] = useState(isCode(query) ? digits(query) : '')
  const [rows, setRows] = useState<MeasureRow[] | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  const revision = act.activeRevisionId

  useEffect(() => {
    if (!revision || view !== 'rows' || rows) return
    legalActsApi.items(revision).then((page) => setRows(page.items ?? [])).catch((reason) => setError(errorMessage(reason)))
  }, [revision, view, rows])
  useEffect(() => {
    if (!revision || view !== 'text' || text !== null) return
    legalActsApi.text(revision).then((page) => setText(page.text)).catch((reason) => setError(errorMessage(reason)))
  }, [revision, view, text])

  const matched = rows?.filter((row) => rowMatches(row, filter)) ?? []
  return <Drawer className="dbase-entry" title={act.officialName || act.title} subtitle={`${act.registryId} · ${act.adiletCode}`} onClose={onClose}>
    {error && <p className="banner error" role="alert">{error}</p>}
    {/* Вид, редакция и ссылка на источник — одной строкой под заголовком. */}
    <p className="dbase-muted dbase-actmeta">
      {kindLabels[act.kind] ?? act.kind}{act.measureType && ` · ${measureLabels[act.measureType] ?? act.measureType}`} · {scopeLabels[act.scope] ?? act.scope}
      {act.revisionDate && ` · редакция от ${day(act.revisionDate)}`}{act.validFrom && ` · действует с ${day(act.validFrom)}`}{act.validTo && ` · до ${day(act.validTo)}${act.validToEstimated ? ' (расчётно)' : ''}`}{' · '}
      {act.sourceUrl ? <a href={act.sourceUrl} target="_blank" rel="noreferrer">Источник<ExternalIcon size={14} /></a> : <a href={`https://adilet.zan.kz/rus/docs/${act.adiletCode}`} target="_blank" rel="noreferrer">На adilet<ExternalIcon size={14} /></a>}
    </p>
    {!revision ? <p className="dbase-muted">Действующей редакции нет — акт не загружен или ждёт одобрения на вкладке «Изменения актов».</p> : <>
      {/* Переключатель, фильтр строк и счётчик — одной полосой. */}
      <div className="dbase-bar">
        <div className="dir-seg" role="tablist" aria-label="Что показать">
          <button type="button" role="tab" className={view === 'rows' ? 'active' : undefined} aria-selected={view === 'rows'} onClick={() => setView('rows')}>Строки перечня ({act.items})</button>
          <button type="button" role="tab" className={view === 'text' ? 'active' : undefined} aria-selected={view === 'text'} onClick={() => setView('text')}>Текст акта</button>
        </div>
        {view === 'rows' && act.items > 0 && <SearchField className="dbase-bar-search" value={filter} onChange={setFilter} placeholder="Код или слово в строке" label="Фильтр строк" />}
        {view === 'rows' && rows && act.items > 0 && <span className="dbase-muted">{filter.trim() ? `Подходит строк: ${matched.length} из ${rows.length}.` : `Строк: ${rows.length}.`}{matched.length > shownRows && ` Показаны первые ${shownRows} — уточните фильтр.`}</span>}
      </div>
      {view === 'rows' ? <>
        {act.items === 0 ? <p className="dbase-muted">Строк с кодами ТН ВЭД в акте нет: его читают целиком (общий акт или правила).</p> : <>
          {!rows ? <p className="dbase-empty">Загрузка…</p> : <>
            <table className="sheet dir-table dbase-table dbase-diff">
              <thead><tr><th className="c-code">Код</th><th className="c-pos">Позиция</th><th className="c-doc">Документ</th><th>Цитата из акта</th></tr></thead>
              <tbody>{matched.slice(0, shownRows).map((row) => <tr key={row.id} className="dbase-static">
                <td className="c-code"><code>{spaced(row.code)}</code>
                  {row.partial && <small title="Мера только на часть позиции">из</small>}
                  {row.exclusion && <small>кроме</small>}
                  {row.needsReview && <i className="badge warn" title={row.reviewNote || undefined}>проверить</i>}
                  {(row.suggestedCodes?.length ?? 0) > 0 && <small title={row.suggestionStatus}>новый код: {row.suggestedCodes!.map(spaced).join(', ')}{row.suggestionStatus === 'approved' && <> <CheckIcon size={14} className="dbase-approved" /></>}</small>}
                </td>
                <td>{row.itemText}<small>{row.section}{row.validFrom && ` · с ${day(row.validFrom)}`}{row.validTo && ` · до ${day(row.validTo)}`}</small></td>
                <td>{row.requiredDoc}{row.docText && row.docText !== row.requiredDoc && <small>{row.docText}</small>}</td>
                <td><small>{row.quote}</small></td>
              </tr>)}</tbody>
            </table>
          </>}
        </>}
      </> : text === null ? <p className="dbase-empty">Загрузка…</p> : <pre className="dbase-text">{text}</pre>}
    </>}
  </Drawer>
}
