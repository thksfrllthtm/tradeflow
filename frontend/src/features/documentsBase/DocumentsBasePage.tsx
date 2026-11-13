import { useEffect, useState } from 'react'
import { ExternalIcon } from '@/shared/components/icons'
import { Alert } from '@/shared/components/Alert/Alert'
import { Toast } from '@/shared/components/Toast/Toast'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { errorMessage } from '@/shared/lib/errorMessage'
import { User } from '@/shared/types/user'
import { formatCode, nameParts } from '@/shared/tnved/codes'
import { AgentResult } from '@/features/goods/agent/agentApi'
import { DocumentsAnswer, documentKindLabels } from '@/features/goods/agent/DocumentsAnswer'
import { CachedPage, Comparison, ComparisonSummary, MigrationReadiness, ReviewVerdict, DocumentsBaseEntry, DocumentsBaseItem, DocumentsBaseSummary, MeasureDifference, documentsBaseApi } from './documentsBaseApi'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import '@/features/agentLog/agentLog.css'
import { LegalActsUpdates } from './LegalActsUpdates'
import { LocalActPanel, LocalActsTable } from './LocalActs'
import { LegalActRow, legalActsApi } from './legalActsApi'
import './documentsBase.css'

type Tab = 'codes' | 'acts' | 'local' | 'compare' | 'updates'

const dateTime = (value: string | null) => value ? new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const When = ({ value }: { value: string | null }) => <time dateTime={value ?? undefined}>{dateTime(value)}</time>
const sizeText = (size: number) => size >= 1_000_000 ? `${(size / 1_000_000).toFixed(1)} млн знаков` : size >= 1000 ? `${Math.round(size / 1000)} тыс. знаков` : `${size} знаков`

// База документов: что программа уже собрала по «Документам для ввоза». Ответы по кодам (последний и все
// прошлые версии), справка tnved.info по коду, акты, на которые ссылаются ответы, и все акты в кэше.
// Только для администратора: сервер проверяет права сам, приложение не показывает страницу остальным.
export function DocumentsBasePage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>('codes')
  const [query, setQuery] = useState('')
  const [summary, setSummary] = useState<DocumentsBaseSummary | null>(null)
  const [items, setItems] = useState<DocumentsBaseItem[] | null>(null)
  const [acts, setActs] = useState<CachedPage[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [openCode, setOpenCode] = useState('')
  const [comparisons, setComparisons] = useState<{ summary: ComparisonSummary; readiness: MigrationReadiness; items: Comparison[] } | null>(null)
  const [openComparison, setOpenComparison] = useState(0)
  const [localActs, setLocalActs] = useState<LegalActRow[] | null>(null)
  const [openAct, setOpenAct] = useState<LegalActRow | null>(null)

  useEffect(() => {
    let active = true
    if (tab === 'updates') return
    const timer = window.setTimeout(() => {
      setLoading(true)
      const load = tab === 'codes'
        ? documentsBaseApi.list(query).then((page) => { if (active) { setSummary(page.summary); setItems(page.items ?? []) } })
        : tab === 'local'
          ? legalActsApi.list(query).then((page) => { if (active) setLocalActs(page.items ?? []) })
        : tab === 'compare'
          ? documentsBaseApi.comparisons().then((page) => { if (active) setComparisons({ summary: page.summary, readiness: page.readiness, items: page.items ?? [] }) })
          : documentsBaseApi.sources(query).then((page) => { if (active) setActs(page.items ?? []) })
      load.catch((reason) => { if (active) setError(errorMessage(reason)) }).finally(() => { if (active) setLoading(false) })
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [tab, query])

  useEffect(() => {
    if (summary || tab === 'codes') return
    documentsBaseApi.list('').then((page) => setSummary(page.summary)).catch(() => undefined)
  }, [summary, tab])

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="documentsBase" onLogout={onLogout} />
    <section className="directory-page alog dbase">
      {/* Сводка — одной строкой справа от заголовка, а не плитками: это справка, главное — таблица. */}
      <PageHead title="База документов" subtitle="Что программа собрала по «Документам для ввоза»: ответы по кодам со всеми версиями, справки tnved.info и тексты актов, которые читали агенты."
        actions={summary && <dl className="dbase-totals">
          <div><dt>Кодов с ответом</dt><dd>{summary.codes.toLocaleString('ru-RU')}</dd></div>
          <div><dt>Ответов с версиями</dt><dd>{summary.answers.toLocaleString('ru-RU')}</dd></div>
          <div><dt>Справок tnved.info</dt><dd>{summary.helps.toLocaleString('ru-RU')}</dd></div>
          <div><dt>Актов в кэше</dt><dd>{summary.acts.toLocaleString('ru-RU')}</dd></div>
        </dl>} />
      {error && <Alert onClose={() => setError('')}>{error}</Alert>}
      <div className="alog-card">
        <div className="alog-filterbar">
          <div className="dir-seg" role="tablist" aria-label="Раздел">
            <button type="button" role="tab" className={tab === 'codes' ? 'active' : undefined} aria-selected={tab === 'codes'} onClick={() => setTab('codes')}>Ответы</button>
            <button type="button" role="tab" className={tab === 'acts' ? 'active' : undefined} aria-selected={tab === 'acts'} onClick={() => setTab('acts')}>Кэш актов</button>
            <button type="button" role="tab" className={tab === 'local' ? 'active' : undefined} aria-selected={tab === 'local'} onClick={() => setTab('local')}>Локальная база</button>
            <button type="button" role="tab" className={tab === 'compare' ? 'active' : undefined} aria-selected={tab === 'compare'} onClick={() => setTab('compare')}>Сравнение</button>
            <button type="button" role="tab" className={tab === 'updates' ? 'active' : undefined} aria-selected={tab === 'updates'} onClick={() => setTab('updates')}>Изменения актов</button>
          </div>
          {loading && <span className="alog-loading" role="status">Загрузка…</span>}
          {tab !== 'compare' && tab !== 'updates' && <SearchField className="dbase-search" value={query} onChange={setQuery}
            placeholder={tab === 'codes' ? 'Код (начало) или товар' : tab === 'local' ? 'Код ТН ВЭД или название акта' : 'Название акта или адрес'} label="Поиск" />}
        </div>
        <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
          {tab === 'codes' ? <CodesTable items={items} onOpen={setOpenCode} />
            : tab === 'compare' ? <ComparisonTable data={comparisons} onOpen={setOpenComparison} />
            : tab === 'updates' ? <LegalActsUpdates />
            : tab === 'local' ? <LocalActsTable acts={localActs} query={query} onOpen={setOpenAct} />
            : <ActsTable acts={acts} />}
        </div>
      </div>
    </section>
    {openCode && <CodePanel code={openCode} onClose={() => setOpenCode('')} />}
    {openAct && <LocalActPanel key={openAct.id} act={openAct} query={query} onClose={() => setOpenAct(null)} />}
    {openComparison > 0 && <ComparisonPanel id={openComparison} onClose={() => setOpenComparison(0)} />}
  </main>
}

function Stat({ label, value, note }: { label: string; value: number; note?: string }) {
  return <div className="alog-stat"><small>{label}</small><strong>{value.toLocaleString('ru-RU')}</strong>{note && <span>{note}</span>}</div>
}

function CodesTable({ items, onOpen }: { items: DocumentsBaseItem[] | null; onOpen: (code: string) => void }) {
  return <table className="sheet dir-table dbase-table">
    <thead><tr>
      <th className="c-code">Код</th><th className="c-name">Товар</th><th className="c-yesno">Меры: нужно / возможно / нет</th>
      <th className="c-kinds">Документы</th><th className="c-when">Сохранён</th>
    </tr></thead>
    <tbody>
      {!items ? <tr><td colSpan={5} className="dbase-empty">Загрузка…</td></tr>
        : items.length === 0 ? <tr><td colSpan={5} className="dbase-empty">Ответов «Документы для ввоза» не найдено.</td></tr>
        : items.map((item) => {
          const kinds = item.kinds.map((kind) => documentKindLabels[kind] || kind).join(' · ')
          return <tr key={item.code} tabIndex={0} onClick={() => onOpen(item.code)} onKeyDown={(event) => { if (event.key === 'Enter') onOpen(item.code) }}>
            <td className="c-code"><code>{formatCode(item.code)}</code></td>
            <td className="c-name"><span title={item.product}>{item.product || '—'}</span></td>
            {/* Нули серые, значимые числа — цветом: глаз сразу видит, где есть «нужно» и «возможно». */}
            <td className="c-yesno"><span className="dbase-yesno">
              <b className={item.yes ? 'ok' : undefined} title="Нужно">{item.yes}</b>/<b className={item.maybe ? 'warn' : undefined} title="Возможно">{item.maybe}</b>/<b title="Не относится">{item.no}</b>
            </span></td>
            <td className="c-kinds">{kinds ? <span title={kinds}>{kinds}</span> : <span className="alog-none">—</span>}</td>
            <td className="c-when"><When value={item.savedAt} /><small>{item.author || '—'}{item.versions > 1 && ` · версий ${item.versions}`}</small></td>
          </tr>
        })}
    </tbody>
  </table>
}

function ActsTable({ acts }: { acts: CachedPage[] | null }) {
  return <table className="sheet dir-table dbase-table">
    <thead><tr><th className="c-title">Документ</th><th className="c-when">Получен</th><th className="c-size">Объём</th></tr></thead>
    <tbody>
      {!acts ? <tr><td colSpan={3} className="dbase-empty">Загрузка…</td></tr>
        : acts.length === 0 ? <tr><td colSpan={3} className="dbase-empty">Актов в кэше не найдено.</td></tr>
        : acts.map((act) => <tr key={act.url} className="dbase-static">
          <td className="c-title"><span>{act.title || act.url}</span><a href={act.url} target="_blank" rel="noreferrer">{act.url.replace(/^https?:\/\//, '')}</a></td>
          <td className="c-when"><When value={act.fetchedAt} /></td>
          <td className="c-size">{sizeText(act.size)}</td>
        </tr>)}
    </tbody>
  </table>
}

// Карточка кода: выбранная версия ответа целиком (как в чате), справка tnved.info и акты из ответов.
function CodePanel({ code, onClose }: { code: string; onClose: () => void }) {
  const [entry, setEntry] = useState<DocumentsBaseEntry | null>(null)
  const [version, setVersion] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    documentsBaseApi.code(code).then((value) => { if (active) setEntry(value) }).catch((reason) => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [code])
  const shown = entry?.versions[version]
  const answer: AgentResult | null = shown ? {
    description: shown.description, documentsCode: code, documents: shown.documents, candidates: [], name: '', notes: '', droppedCodes: [], quotesRemoved: 0,
  } : null
  const name = entry?.name ? nameParts(entry.name).at(-1) : ''
  return <Drawer className="dbase-entry" title={<code>{formatCode(code)}</code>} subtitle={name} onClose={onClose}>
        {error && <Alert>{error}</Alert>}
        {!entry && !error && <p className="dbase-empty">Загрузка…</p>}
        {entry && <>
          {/* Версий бывает много — выпадающий список в одну строку вместо ряда кнопок, который переносится. */}
          {entry.versions.length > 1 && <label className="dbase-versions">
            <span>Версия ответа</span>
            <select value={version} onChange={(event) => setVersion(Number(event.target.value))}>
              {entry.versions.map((item, index) => <option key={item.id} value={index}>{dateTime(item.savedAt)}{index === 0 ? ' · последняя' : ''}</option>)}
            </select>
          </label>}
          {shown && <p className="dbase-product dbase-goods"><b>Товар</b>{shown.product || '—'}<small><When value={shown.savedAt} /> · {shown.author || '—'}{shown.sessionId ? ` · подбор №${shown.sessionId}` : ''}</small></p>}
          {answer ? <DocumentsAnswer result={answer} /> : <p className="dbase-empty">По этому коду ответов ещё нет.</p>}

          <section className="dbase-block">
            <h3>Акты из ответов</h3>
            {entry.acts.length === 0 ? <p className="dbase-muted">Ссылок на акты в ответах нет.</p>
              : <ul className="dbase-acts">{entry.acts.map((act) => <li key={act.url}>
                <a href={act.url} target="_blank" rel="noreferrer" title={act.title || act.url}>{act.title || act.url.replace(/^https?:\/\//, '')}</a>
                <small>{new URL(act.url).hostname.replace(/^www\./, '')} · {act.cached ? <>в кэше с <When value={act.fetchedAt} /> · {sizeText(act.size)}</> : 'текста в кэше нет'}</small>
              </li>)}</ul>}
          </section>

          <section className="dbase-block">
            <h3>Справка tnved.info</h3>
            {entry.help ? <details className="dbase-help">
              <summary>Получена <When value={entry.help.fetchedAt} /> · {sizeText(entry.help.text.length)} <a href={entry.help.url} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>на сайте<ExternalIcon size={14} /></a></summary>
              <pre>{entry.help.text}</pre>
            </details> : <p className="dbase-muted">Справки по коду в кэше нет.</p>}
          </section>
        </>}
  </Drawer>
}

const appliesLabels: Record<string, string> = { yes: 'нужно', maybe: 'возможно', no: 'не относится', market: 'для рынка' }
const appliesTones: Record<string, string> = { yes: 'ok', maybe: 'warn' }
const differenceLabels: Record<MeasureDifference['type'], string> = {
  needs_tnved_only: '«нужно» только у справки', needs_local_only: '«нужно» только у локальной базы', maybe: 'расходятся «возможно»', same: 'совпадает',
  known: 'известное различие: регламент без таможенного перечня',
}
const differenceOrder: MeasureDifference['type'][] = ['needs_tnved_only', 'needs_local_only', 'maybe', 'known', 'same']
const sideLabels = { both: 'оба источника', tnved: 'только справка', local: 'только локальная база' }

// Сравнение источников: сводка и запуски, сначала с расхождениями по «нужно».
// Готовность к переезду: критерий — не меньше 100 полных сравнений и ни одной подтверждённой ошибки локальной базы.
const readyComparisons = 100
function Readiness({ readiness }: { readiness: MigrationReadiness }) {
  const ready = readiness.fullComparisons >= readyComparisons && readiness.localWrong === 0
  const left = readiness.needsTnvedOnly - readiness.reviewed
  // Обычное состояние «пока нет» длится неделями — поэтому белая карточка со статус-точкой, а не жёлтая тревога.
  return <section className="dbase-readiness" aria-labelledby="dbase-readiness-title">
    <header>
      <h3 id="dbase-readiness-title">Готовность к переезду на локальную базу</h3>
      <span className={`status-dot ${ready ? 'ok' : 'warn'}`}>{ready ? 'Критерий выполнен' : 'Пока нет'}</span>
    </header>
    <dl>
      <div><dt>Полных сравнений</dt><dd><b>{readiness.fullComparisons}</b> из {readyComparisons}</dd>
        <progress value={Math.min(readiness.fullComparisons, readyComparisons)} max={readyComparisons} aria-hidden="true" /></div>
      <div className={left > 0 ? 'warn' : undefined}><dt>«Нужно» у справки tnved, нет у локальной базы (без известных различий)</dt>
        <dd><b>{readiness.needsTnvedOnly}</b> · разобрано {readiness.reviewed}{left > 0 && `, осталось ${left}`}</dd></div>
      <div className={readiness.localWrong > 0 ? 'bad' : undefined}><dt>Ошибки по разбору</dt>
        <dd>локальная база — <b>{readiness.localWrong}</b>, справка tnved — <b>{readiness.tnvedWrong}</b></dd></div>
    </dl>
    <small>Критерий: не меньше {readyComparisons} полных сравнений и 0 подтверждённых ошибок локальной базы. Разбор — в карточке сравнения.</small>
  </section>
}

function ComparisonTable({ data, onOpen }: { data: { summary: ComparisonSummary; readiness: MigrationReadiness; items: Comparison[] } | null; onOpen: (id: number) => void }) {
  if (!data) return <p className="dbase-empty">Загрузка…</p>
  const { summary, items } = data
  return <>
    <div className="dbase-compare-head">
    <Readiness readiness={data.readiness} />
    <div className="alog-summary dbase-compare-summary">
      <Stat label="Сравнено запусков" value={summary.total} note={`полных прогонов ${summary.full}`} />
      <Stat label="Полных совпали" value={summary.fullMatched} note="меры и статусы" />
      <Stat label="«Нужно» только у справки" value={summary.needsTnvedOnly} />
      <Stat label="«Нужно» только у локальной базы" value={summary.needsLocalOnly} />
      <Stat label="Расходятся «возможно»" value={summary.maybeDiff} />
      <Stat label="Известные различия" value={summary.knownDiff} note="регламенты без таможенного перечня" />
      <Stat label="Актов только у справки" value={summary.actsTnvedOnly} note={`только у базы — ${summary.actsLocalOnly}`} />
    </div>
    </div>
    <table className="sheet dir-table dbase-table">
      <thead><tr>
        <th className="c-code">Код</th><th className="c-when">Запуск</th><th className="c-measures">«Нужно» справка / база</th>
        <th className="c-measures">«Возможно»</th><th className="c-measures">Акты справка / база</th><th className="c-kinds">Прогон</th>
      </tr></thead>
      <tbody>
        {items.length === 0 ? <tr><td colSpan={6} className="dbase-empty">Сравнений пока нет: они появляются при TNVED_DOCUMENTS_SOURCE=both.</td></tr>
          : items.map((item) => <tr key={item.id} tabIndex={0} onClick={() => onOpen(item.id)} onKeyDown={(event) => { if (event.key === 'Enter') onOpen(item.id) }}>
            <td className="c-code"><code>{formatCode(item.code)}</code></td>
            <td className="c-when"><When value={item.createdAt} /><small>{item.sessionId ? `подбор №${item.sessionId}` : '—'}</small></td>
            <td className="c-measures">{item.fullRun ? <span className="dbase-counts"><b className={item.needsTnvedOnly ? 'count warn' : 'count'}>{item.needsTnvedOnly}</b><b className={item.needsLocalOnly ? 'count warn' : 'count'}>{item.needsLocalOnly}</b></span> : <span className="alog-none">—</span>}</td>
            <td className="c-measures">{item.fullRun ? item.maybeDiff : <span className="alog-none">—</span>}</td>
            <td className="c-measures">{item.actsTnvedOnly} / {item.actsLocalOnly}</td>
            <td className="c-kinds">{item.error ? <i className="badge error" title={item.error}>ошибка</i> : item.fullRun ? <i className="badge ok">полный</i> : <i className="badge">акты</i>}</td>
          </tr>)}
      </tbody>
    </table>
  </>
}

// Одно сравнение: акты по источникам и меры обоих ответов рядом, с цитатами.
function ComparisonPanel({ id, onClose }: { id: number; onClose: () => void }) {
  const [row, setRow] = useState<Comparison | null>(null)
  const [error, setError] = useState('')
  // Ошибка отметки — тостом; ошибка загрузки сравнения — в панели.
  const [reviewError, setReviewError] = useState('')
  async function review(key: string, verdict: ReviewVerdict) {
    try {
      await documentsBaseApi.review(id, key, verdict)
      setRow((current) => current && { ...current, reviews: { ...(current.reviews ?? {}), [key]: verdict } })
    } catch (reason) { setReviewError(errorMessage(reason)) }
  }
  useEffect(() => {
    let active = true
    documentsBaseApi.comparison(id).then((value) => { if (active) setRow(value) }).catch((reason) => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [id])
  const differences = [...(row?.differences ?? [])].sort((a, b) => differenceOrder.indexOf(a.type) - differenceOrder.indexOf(b.type))
  return <Drawer className="dbase-entry" title={row ? <code>{formatCode(row.code)}</code> : 'Сравнение'} subtitle={row ? dateTime(row.createdAt) : ''} onClose={onClose}>
    {error && <Alert>{error}</Alert>}
    {reviewError && <Toast onClose={() => setReviewError('')}>{reviewError}</Toast>}
    {!row && !error && <p className="dbase-empty">Загрузка…</p>}
    {row && <>
      {row.error && <Alert>{row.error}</Alert>}
      <section className="dbase-block">
        <h3>Акты</h3>
        <table className="sheet dir-table dbase-table">
          <thead><tr><th>Акт</th><th className="c-measures">Позиций справка / база</th><th className="c-kinds">Где</th></tr></thead>
          <tbody>{(row.acts ?? []).map((act) => <tr key={act.key} className="dbase-static">
            <td className="c-title"><span>{act.localTitle || act.tnvedTitle}</span></td>
            <td className="c-measures">{act.tnvedPositions} / {act.localPositions}</td>
            <td className="c-kinds"><i className={act.side === 'both' ? 'badge ok' : 'badge warn'}>{sideLabels[act.side]}</i></td>
          </tr>)}</tbody>
        </table>
      </section>
      <section className="dbase-block">
        <h3>Меры</h3>
        {!row.fullRun ? <p className="dbase-muted">Полного прогона по локальной базе не было — сравнены только акты.</p>
          : <table className="sheet dir-table dbase-table dbase-diff dbase-measures">
            <thead><tr><th>Расхождение</th><th>Справка tnved.info</th><th>Локальная база</th></tr></thead>
            <tbody>{differences.map((difference) => <tr key={difference.key} className="dbase-static">
              <td><i className={difference.type === 'same' || difference.type === 'known' ? 'badge' : 'badge warn'}>{differenceLabels[difference.type]}</i>
                {difference.type === 'needs_tnved_only' && <div className="dbase-review" role="group" aria-label="Кто ошибся">
                  {(['local_wrong', 'tnved_wrong'] as const).map((verdict) => <button key={verdict} type="button"
                    className={row.reviews?.[difference.key] === verdict ? 'sm' : 'secondary sm'} aria-pressed={row.reviews?.[difference.key] === verdict}
                    onClick={() => void review(difference.key, verdict)}>{verdict === 'local_wrong' ? 'Ошиблась база' : 'Ошиблась справка'}</button>)}
                </div>}
              </td>
              <Side measure={difference.tnvedMeasure} applies={difference.tnvedApplies} basis={difference.tnvedBasis} />
              <Side measure={difference.localMeasure} applies={difference.localApplies} basis={difference.localBasis} />
            </tr>)}</tbody>
          </table>}
        {row.fullRun && <p className="dbase-muted">Прогон по локальной базе стоил ${Number(row.localCostUsd).toFixed(3)}.</p>}
      </section>
    </>}
  </Drawer>
}

function Side({ measure, applies, basis }: { measure?: string; applies?: string; basis?: string }) {
  if (!measure) return <td className="alog-none">нет меры</td>
  return <td><i className={`badge ${appliesTones[applies ?? ''] ?? ''}`}>{appliesLabels[applies ?? ''] ?? applies}</i> {measure}{basis && <blockquote className="dbase-quote">{basis}</blockquote>}</td>
}
