import { useCallback, useEffect, useState } from 'react'
import { ExternalIcon } from '@/shared/components/icons'
import { Alert } from '@/shared/components/Alert/Alert'
import { Toast } from '@/shared/components/Toast/Toast'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { Button } from '@/shared/components/Button/Button'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatCode } from '@/shared/tnved/codes'
import { Amendment, DiffRow, LegalActsCheck, RevisionDetail, RevisionRow, SuggestionGroup, legalActsApi } from './legalActsApi'

const dateTime = (value: string | null) => value ? new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const day = (value: string | null) => value ? new Date(value).toLocaleDateString('ru-RU') : '—'

// Изменения актов: недельная проверка (кнопка — запуск сейчас), предупреждения (API adilet, изменяющие
// решения новее сводной редакции), новые редакции на одобрение и коды прошлой редакции ТН ВЭД с предложенными
// новыми кодами. Ничего не активируется само: решает администратор.
export function LegalActsUpdates() {
  const [checks, setChecks] = useState<LegalActsCheck[] | null>(null)
  const [amendments, setAmendments] = useState<Amendment[]>([])
  const [revisions, setRevisions] = useState<RevisionRow[] | null>(null)
  const [suggestions, setSuggestions] = useState<SuggestionGroup[] | null>(null)
  const [openRevision, setOpenRevision] = useState(0)
  const [error, setError] = useState('')
  // Ошибки действий («Проверить сейчас», «Учтено», «Применить» / «Отклонить») — тостом; ошибка загрузки — в странице.
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    legalActsApi.checks().then((page) => { setChecks(page.items ?? []); setAmendments(page.amendments ?? []) }).catch((reason) => setError(errorMessage(reason)))
    legalActsApi.revisions('pending').then((page) => setRevisions(page.items ?? [])).catch((reason) => setError(errorMessage(reason)))
    legalActsApi.suggestions().then((page) => setSuggestions(page.items ?? [])).catch((reason) => setError(errorMessage(reason)))
  }, [])
  useEffect(load, [load])

  const last = checks?.[0]
  const running = last?.status === 'running'
  // Идёт проверка — обновляем раз в 5 секунд, пока не закончится.
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(load, 5000)
    return () => window.clearInterval(timer)
  }, [running, load])

  async function startCheck() {
    setBusy(true); setError(''); setActionError('')
    try { await legalActsApi.check(); load() } catch (reason) { setActionError(errorMessage(reason)) } finally { setBusy(false) }
  }

  return <div className="dbase-updates">
    {error && <Alert onClose={() => setError('')}>{error}</Alert>}
    {actionError && <Toast onClose={() => setActionError('')}>{actionError}</Toast>}
    <section className="dbase-block">
      <div className="dbase-check-head">
        <h3>Проверка актов</h3>
        <Button loading={busy || running} loadingText="Проверяем…" onClick={() => void startCheck()}>Проверить сейчас</Button>
      </div>
      {!checks ? <p className="loading-text dbase-muted">Загружаем…</p> : !last ? <p className="dbase-muted">Проверок ещё не было. По расписанию её запускает внешний вызов (LEGAL_ACTS_CHECK_TOKEN), раз в неделю.</p>
        : <CheckSummary check={last} amendments={amendments} onResolved={load} onError={setActionError} />}
    </section>

    <section className="dbase-block">
      <h3>Новые редакции на одобрение</h3>
      {!revisions ? <p className="loading-text dbase-muted">Загружаем…</p> : revisions.length === 0 ? <p className="dbase-muted">Новых редакций нет.</p>
        : <table className="sheet dir-table tall dbase-table">
          <thead><tr><th>Акт</th><th className="c-when">Редакция</th><th className="c-measures">Строк</th><th>Проверить</th></tr></thead>
          <tbody>{revisions.map((row) => <tr key={row.id} tabIndex={0} onClick={() => setOpenRevision(row.id)} onKeyDown={(event) => { if (event.key === 'Enter') setOpenRevision(row.id) }}>
            <td className="c-title"><span>{row.officialName || row.title}</span><small>{row.registryId} · {row.adiletCode}</small></td>
            <td className="c-when">{day(row.revisionDate)}<small>скачана {dateTime(row.fetchedAt)}</small></td>
            <td className="c-measures">{row.items}</td>
            <td>{row.attention ? <i className="badge warn" title={row.attention}>внимательно</i> : <span className="alog-none">—</span>}{row.apiProblem && <i className="badge warn" title={row.apiProblem}>с zakon.uchet.kz</i>}</td>
          </tr>)}</tbody>
        </table>}
    </section>

    <section className="dbase-block">
      <h3>Коды прошлой редакции ТН ВЭД</h3>
      <p className="dbase-muted">Кода нет в текущей номенклатуре. Пока новый код не подтверждён, строка находится и по предложенному коду, но только как «возможно» с пометкой «код прошлой редакции».</p>
      {!suggestions ? <p className="loading-text dbase-muted">Загружаем…</p> : suggestions.length === 0 ? <p className="dbase-muted">Неподтверждённых кодов нет.</p>
        : <table className="sheet dir-table tall dbase-table">
          <thead><tr><th className="c-code">Код в акте</th><th>Новый код</th><th>Откуда предложение</th><th className="c-measures">Строк</th><th>Акты</th></tr></thead>
          <tbody>{suggestions.map((group) => <SuggestionRow key={group.codePrefix + group.suggestionSource} group={group} onDone={load} onError={setActionError} />)}</tbody>
        </table>}
    </section>
    {openRevision > 0 && <RevisionPanel id={openRevision} onClose={() => setOpenRevision(0)} onDecided={() => { setOpenRevision(0); load() }} />}
  </div>
}

function CheckSummary({ check, amendments, onResolved, onError }: { check: LegalActsCheck; amendments: Amendment[]; onResolved: () => void; onError: (message: string) => void }) {
  async function resolve(item: Amendment) {
    try { await legalActsApi.resolveAmendment(item.amendingCode, item.actId); onResolved() } catch (reason) { onError(errorMessage(reason)) }
  }
  const report = check.report ?? {}
  const statusText = { running: 'Идёт', done: 'Завершена', failed: 'Не удалась' }[check.status]
  const statusTone = { running: 'info', done: 'ok', failed: 'error' }[check.status]
  return <>
    <div className="dbase-check-meta">
      <p><span className={`status-dot ${statusTone}`}>{statusText}</span> · {check.trigger === 'schedule' ? 'по расписанию' : 'вручную'} · начата {dateTime(check.startedAt)}{check.finishedAt && `, закончена ${dateTime(check.finishedAt)}`}</p>
      <p>Проверено актов {check.checked} · изменились {check.changed} · не скачались {check.failed}</p>
    </div>
    {/* Решение и кнопка «Учтено» — строкой списка: кнопка всегда справа, не внутри текста. */}
    {amendments.length > 0 && <Alert tone="warn" className="dbase-alert">
      <b>Изменяющие решения новее сводной редакции ({amendments.length}).</b> Сводный текст на adilet ещё не обновлён — проверьте вручную, вошло ли изменение.
      <ul className="dbase-alert-list">{amendments.map((item) => <li key={item.amendingCode + item.actId}>
        <span className="dbase-alert-main">
          <a href={`https://adilet.zan.kz/rus/docs/${item.amendingCode}`} target="_blank" rel="noreferrer">{item.amendingTitle}</a>
          <small>изменяет {item.registryId} ({item.actCode}) · сводная редакция от {day(item.actRevision)}</small>
        </span>
        <button type="button" className="secondary sm" aria-label={`Учтено: ${item.amendingTitle}`} onClick={() => void resolve(item)}>Учтено</button>
      </li>)}</ul>
    </Alert>}
    {(report.expiring?.length ?? 0) > 0 && <Alert tone="warn" className="dbase-alert">
      <b>Временные меры с расчётным сроком ({report.expiring!.length}).</b> Приказ о продлении — новый акт: найдите его и добавьте в реестр.
      <ul>{report.expiring!.map((item) => <li key={item.code}>{item.registryId} ({item.code}): {item.error}</li>)}</ul>
    </Alert>}
    {(report.apiProblems?.length ?? 0) > 0 && <Alert tone="warn" className="dbase-alert">
      <b>API adilet не ответил или сменил формат ({report.apiProblems!.length}).</b> Тексты взяты с zakon.uchet.kz.
      <ul>{report.apiProblems!.slice(0, 10).map((item) => <li key={item.code}>{item.registryId} ({item.code}): {item.error}</li>)}</ul>
    </Alert>}
    {(report.failed?.length ?? 0) > 0 && <details className="dbase-help"><summary>Не скачались ({report.failed!.length})</summary>
      <ul>{report.failed!.map((item, index) => <li key={index}>{item.registryId} ({item.code}): {item.error}</li>)}</ul>
    </details>}
  </>
}

function SuggestionRow({ group, onDone, onError }: { group: SuggestionGroup; onDone: () => void; onError: (message: string) => void }) {
  const candidates = group.suggestedCodes ?? []
  const [code, setCode] = useState(candidates[0] ?? '')
  // Какая кнопка нажата: на ней спиннер, обе недоступны.
  const [busy, setBusy] = useState<'apply' | 'reject' | null>(null)
  async function apply(reject: boolean) {
    setBusy(reject ? 'reject' : 'apply')
    try { await legalActsApi.applySuggestion(group.codePrefix, code, reject); onDone() } catch (reason) { onError(errorMessage(reason)) } finally { setBusy(null) }
  }
  return <tr className="dbase-static">
    <td className="c-code" title={group.quote}><code>{formatCode(group.codePrefix)}</code></td>
    <td><div className="dbase-suggest">
      <input className="sm" list={`codes-${group.codePrefix}`} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} aria-label="Новый код" size={12} />
      <datalist id={`codes-${group.codePrefix}`}>{candidates.map((item) => <option key={item} value={item}>{formatCode(item)}</option>)}</datalist>
      <Button size="sm" disabled={busy !== null || code.length < 2} loading={busy === 'apply'} onClick={() => void apply(false)}>Применить</Button>
      {candidates.length > 0 && <Button variant="secondary" size="sm" disabled={busy !== null} loading={busy === 'reject'} onClick={() => void apply(true)}>Отклонить</Button>}
    </div></td>
    <td><small>{group.suggestionSource || 'кандидатов нет — укажите код вручную'}</small>{candidates.length > 1 && <small>вариантов {candidates.length}: {candidates.map(formatCode).join(', ')}</small>}</td>
    <td className="c-measures">{group.items}</td>
    <td><small>{group.acts}</small></td>
  </tr>
}

function RevisionPanel({ id, onClose, onDecided }: { id: number; onClose: () => void; onDecided: () => void }) {
  const [revision, setRevision] = useState<RevisionDetail | null>(null)
  const [error, setError] = useState('')
  // Ошибка одобрения / отклонения — тостом; ошибка загрузки редакции — в панели.
  const [decideError, setDecideError] = useState('')
  // Какое решение отправляется: на его кнопке спиннер, обе недоступны.
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  useEffect(() => {
    let active = true
    legalActsApi.revision(id).then((value) => { if (active) setRevision(value) }).catch((reason) => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [id])
  async function decide(approve: boolean) {
    setBusy(approve ? 'approve' : 'reject'); setDecideError('')
    try { await (approve ? legalActsApi.approve(id) : legalActsApi.reject(id)); onDecided() } catch (reason) { setDecideError(errorMessage(reason)) } finally { setBusy(null) }
  }
  const diff = revision?.diff
  const counts = diff?.counts
  // Одобрить и отклонить — в подвале панели: видны сразу, без прокрутки длинного списка различий.
  const footer = revision?.status === 'pending' ? <>
    <Button variant="secondary" disabled={busy !== null} loading={busy === 'reject'} onClick={() => void decide(false)}>Отклонить</Button>
    <Button disabled={busy !== null} loading={busy === 'approve'} onClick={() => void decide(true)}>Одобрить — сделать действующей</Button>
  </> : undefined
  return <Drawer className="dbase-entry" title={`Редакция №${id}`} subtitle={revision ? `от ${day(revision.revisionDate)}` : ''} onClose={onClose} footer={footer}>
    {error && <Alert>{error}</Alert>}
    {decideError && <Toast onClose={() => setDecideError('')}>{decideError}</Toast>}
    {!revision && !error && <p className="loading-text dbase-empty">Загружаем…</p>}
    {revision && <>
      {revision.attention && <Alert tone="warn" className="dbase-alert"><b>Проверьте внимательно:</b> {revision.attention}</Alert>}
      <p className="dbase-product"><a href={revision.sourceUrl} target="_blank" rel="noreferrer">Текст редакции<ExternalIcon size={14} /></a>
        <small>{revision.source === 'zakon' ? `с zakon.uchet.kz (API adilet: ${revision.apiProblem})` : 'API adilet'}{counts && ` · строк было ${counts.OldRows}, стало ${counts.NewRows}`}</small></p>
      {counts && <p className="dbase-muted">Строк перечня: добавлено {counts.Added}, удалено {counts.Removed}, изменено {counts.Changed}. Абзацев текста: новых {counts.AddedLines}, исчезло {counts.RemovedLines}.</p>}
      <DiffTable title="Добавленные строки" rows={diff?.addedRows} />
      <DiffTable title="Удалённые строки" rows={diff?.removedRows} />
      <DiffTable title="Изменённые строки" rows={diff?.changedRows} withBefore />
      {(diff?.addedLines?.length ?? 0) + (diff?.removedLines?.length ?? 0) > 0 && <details className="dbase-help"><summary>Изменения текста</summary>
        {diff?.addedLines?.map((line, index) => <p key={`a${index}`} className="dbase-line-added">+ {line}</p>)}
        {diff?.removedLines?.map((line, index) => <p key={`r${index}`} className="dbase-line-removed">− {line}</p>)}
      </details>}
    </>}
  </Drawer>
}

function DiffTable({ title, rows, withBefore = false }: { title: string; rows?: DiffRow[]; withBefore?: boolean }) {
  if (!rows || rows.length === 0) return null
  return <section className="dbase-block">
    <h3>{title} ({rows.length})</h3>
    <table className="sheet dir-table tall dbase-table dbase-diff">
      <thead><tr><th className="c-code">Код</th><th>Позиция</th><th>Документ</th>{withBefore && <th>Было</th>}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index} className="dbase-static">
        <td className="c-code"><code>{formatCode(row.code)}</code></td>
        <td>{row.text}<small>{row.section}{row.validFrom && ` · с ${row.validFrom}`}</small></td>
        <td>{row.requiredDoc}</td>
        {withBefore && <td><small>{row.before}</small></td>}
      </tr>)}</tbody>
    </table>
  </section>
}
