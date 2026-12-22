import { ChangeEvent, ReactNode, useEffect, useState } from 'react'
import { ExternalIcon } from '@/shared/components/icons'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button, FileButton } from '@/shared/components/Button/Button'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Alert } from '@/shared/components/Alert/Alert'
import { request } from '@/shared/api/client'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatDisplayNumber } from '@/shared/lib/formatDisplayNumber'
import { formatRuDate, formatRuTime } from '@/shared/lib/dates'
import { plural } from '@/shared/lib/plural'
import { User } from '@/shared/types/user'
import { NomenclatureImport } from '@/shared/tnved/nomenclature'
import { formatCode } from '@/shared/tnved/codes'
import { TrademarkImport, TrademarkSource, TrademarkSummary, trademarksApi } from '@/shared/trademarks/trademarks'
import { DirectoryImportResult } from '@/features/directories/common/directoryTransfer'
import { NomenclatureChange, NomenclatureUpload, nomenclatureApi } from '@/features/directories/nomenclature/nomenclatureApi'
import { AntiDumpingImport, antiDumpingApi } from '@/features/directories/nomenclature/antiDumping'
import { KzImport, KzImportResult } from '@/features/directories/kzList/kzListApi'
import { kzImportText, useKzListUpload } from '@/features/directories/kzList/KzListPanel'
import { useRiskIndicatorsUpload } from '@/features/directories/riskIndicators/RiskIndicatorsPanel'
import { RiskImportResult } from '@/features/directories/riskIndicators/riskIndicatorsApi'
import { DataChanges } from '@/shared/types/dataChanges'
import { DocumentsSource, documentsBaseApi } from '@/features/documentsBase/documentsBaseApi'
import { ModelRoles, agentLogApi } from '@/features/agentLog/agentLogApi'
import { PriceAIProvider, PriceAISettings, pricingApi } from '@/features/goods/pricingApi'
import { MarkingAISettings, markingApi } from '@/features/marking/markingApi'
import '@/shared/styles/list-page.css'
import '@/features/directories/components/DirectoryTransfer.css'
import '@/features/directories/kzList/KzListPanel.css'
import './DataUpdatesPage.css'

// Файл ТРОИС на сайте КГД новее последней загрузки: «новый реестр от 09.11.2026 · Скачать файл»; тот же или
// старше — дата файла на сайте; сайт не ответил — так и пишем.
function trademarkSourceNote(source: TrademarkSource | null, importedAt: string | undefined) {
  if (!source) return null
  if (!source.file) return <> · <span className="badge">Сайт КГД не ответил</span></>
  const date = formatRuDate(source.file.date)
  if (importedAt && source.file.date <= importedAt.slice(0, 10)) return <> · на сайте КГД файл от {date} — загружен</>
  return <> · <span className="badge warn">На сайте КГД новый реестр от {date}</span> <a href={source.file.url} target="_blank" rel="noreferrer">Скачать файл</a></>
}

// Приказ утильсбора: редакция, по которой заполнены ставки в программе, и редакция на adilet ("" — не узнали).
type UtilFeeAct = { code: string; name: string; url: string; revision: string; current?: string; newer?: boolean; failed?: boolean }
const utilFeeLink = 'https://adilet.zan.kz/rus/docs/V2100025100'

type UtilFeeCheck = { acts: UtilFeeAct[]; checkedAt: string }

// Всё совпало — «Изменений нет: Методика № 448 (ред. 07.05.2026), …»; иначе по каждому приказу: новее — метка
// и ссылка, adilet не ответил — метка. В конце — когда сверено.
function utilFeeNote(check: UtilFeeCheck | null) {
  if (!check) return 'Сверяем редакции приказов с adilet…'
  if (check.acts.length === 0) return 'Не удалось сверить с adilet'
  const at = new Date(check.checkedAt)
  // Старый backend (frontend на Vercel выкладывается раньше Render) времени не отдаёт — без «проверено».
  const checked = Number.isNaN(at.getTime()) ? '' : ` · проверено ${at.toLocaleDateString('ru-RU')}, ${formatRuTime(at)}`
  if (check.acts.every((act) => !act.newer && !act.failed)) {
    return <><span className="badge ok">Изменений нет</span> ставки по действующим редакциям: {check.acts.map((act) => `${act.name} (ред. ${formatRuDate(act.revision)})`).join(', ')}{checked}</>
  }
  return <>{check.acts.map((act, index) => <span key={act.code}>{index > 0 && ' · '}{act.name} — ставки по редакции {formatRuDate(act.revision)}
    {act.newer ? <> <span className="badge warn">на adilet новая редакция от {formatRuDate(act.current!)} — ставки нужно обновить</span> <a href={act.url} target="_blank" rel="noreferrer">Открыть</a></>
      : act.failed ? <> <span className="badge">adilet не ответил</span></> : ', на adilet та же'}</span>)}{checked}</>
}

// Откуда скачивать данные. ponytail: у КГД нет постоянной ссылки на файлы СУР — ведём на главную сайта.
const links = {
  nomenclature: 'https://www.tws.by/tws/tnved/download',
  kzList: 'https://eec.eaeunion.org/comission/department/catr/ttr/stavki.php',
  antiDumping: 'https://remedies.eaeunion.org/dimd/ru/security/actions',
  kgd: 'https://kgd.gov.kz/',
}

// Результат последнего обновления набора — сервер хранит ответ загрузки (data_update_results). Для антидемпинга —
// что изменилось в реестре ЕЭК; для СУР — ответ последней загрузки каждого профиля по его номеру.
type MeasureRef = { number: string; shortName: string }
type MeasureChanges = { measureCount: number; added: MeasureRef[]; removed: MeasureRef[]; changed: MeasureRef[] }
type Results = { nomenclature: NomenclatureUpload; kz: KzImportResult; antidumping: MeasureChanges; trademarks: TrademarkImport; sir: Record<string, RiskImportResult> }
type Dataset = keyof Results
type Last = { [K in Dataset]?: { result: Results[K]; updatedAt: string; updatedByName: string } }
// Сервер хранит ответ загрузки номенклатуры как есть — { import, changes }; страница работает с плоским видом, как nomenclatureApi.upload.
type Saved = Omit<Last, 'nomenclature'> & { nomenclature?: { result: { import: NomenclatureImport; changes?: NomenclatureChange[] }; updatedAt: string; updatedByName: string } }
const loadSaved = () => request<Saved>('/api/data-updates').then(({ nomenclature, ...rest }): Last =>
  nomenclature ? { ...rest, nomenclature: { ...nomenclature, result: { ...nomenclature.result.import, changes: nomenclature.result.changes ?? [] } } } : rest)

const codes = (count: number) => `${formatDisplayNumber(count)} ${plural(count, 'код', 'кода', 'кодов')}`
const changeLabels = { added: 'Новый', removed: 'Удалён', changed: 'Изменён' }
const changeTones = { added: 'ok', removed: 'error', changed: 'warn' }

// «04.11.2026, admin · подробности» или «Ещё не загружено».
function updated(at?: string, by?: string, details?: ReactNode) {
  if (!at) return 'Ещё не загружено.'
  return <><time dateTime={at}>{formatRuDate(at.slice(0, 10))}</time>{by && `, ${by}`}{details && <> · {details}</>}</>
}

const staleDays = 30
const isStale = (at: string) => Date.now() - Date.parse(at) > staleDays * 24 * 60 * 60 * 1000

// Строка набора данных: точка-статус (зелёная — загружено, жёлтая — не обновлялось больше 30 дней, серая — ещё нет),
// название и источник, дата обновления; справа кнопка; под строкой — сообщения и подробности.
// status — точка без даты загрузки (утильсбор: ставки в коде, «загрузки» нет).
function Row({ title, updatedAt, status, meta, source, sourceTitle, action, children }: { title: string; updatedAt?: string; status?: 'ok' | 'warn' | ''; meta: ReactNode; source: string; sourceTitle: string; action: ReactNode; children?: ReactNode }) {
  const stale = updatedAt !== undefined && isStale(updatedAt)
  const tone = status ?? (!updatedAt ? '' : stale ? 'warn' : 'ok')
  return <li className={tone ? `du-row ${tone}` : 'du-row'}>
    <span className={tone ? `status-dot ${tone}` : 'status-dot'} aria-hidden="true" />
    <div className="du-main">
      <span className="du-title"><b>{title}</b><a className="du-source" href={source} target="_blank" rel="noreferrer" title={sourceTitle}>{new URL(source).hostname.replace(/^www\./, '')}<ExternalIcon size={14} /></a></span>
      <span className="du-meta">{meta}{stale && <span className="badge warn">Не обновлялось больше {staleDays} дней</span>}</span>
    </div>
    <div className="du-action">{action}</div>
    {children && <div className="du-extra">{children}</div>}
  </li>
}

function UploadButton({ busy, label, accept, title, onChange }: { busy: string; label: string; accept: string; title: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void }) {
  return <FileButton className="kz-file" accept={accept} onChange={onChange} busy={busy !== ''} title={title}>{busy || label}</FileButton>
}

// Строка изменения: у изменённого кода — что было и что стало (только то, что поменялось).
function ChangeRow({ change }: { change: NomenclatureChange }) {
  const nameChanged = change.kind === 'changed' && change.oldName !== change.name
  const rateChanged = change.kind === 'changed' && change.oldTariffText !== change.tariffText
  return <li className="nom-change">
    <span className={`badge ${changeTones[change.kind]} nom-change-kind`}>{changeLabels[change.kind]}</span>
    <code>{formatCode(change.code)}</code>
    <span className="nom-change-text">
      {change.kind === 'changed'
        ? <>{nameChanged ? <><s>{change.oldName}</s> → {change.name}</> : change.name}{rateChanged && <small>Ставка: <s>{change.oldTariffText || '—'}</s> → {change.tariffText || '—'}</small>}</>
        : <>{change.kind === 'added' ? change.name : change.oldName}<small>Ставка: {(change.kind === 'added' ? change.tariffText : change.oldTariffText) || '—'}</small></>}
    </span>
  </li>
}

const ok = (text: string) => text && <Alert tone="ok">{text}</Alert>
const fail = (text: string) => text && <Alert>{text}</Alert>

function NomenclatureResult({ result }: { result: NomenclatureUpload }) {
  const total = result.addedCount + result.removedCount + result.changedCount
  return <>
    {ok(`Загружено ${codes(result.codeCount)}: новых ${formatDisplayNumber(result.addedCount)}, удалено ${formatDisplayNumber(result.removedCount)}, изменились наименование или ставка — ${formatDisplayNumber(result.changedCount)}.`)}
    {result.changes.length > 0 && <ul className="nom-changes">
      {result.changes.map((change) => <ChangeRow key={change.code} change={change} />)}
      {result.changes.length < total && <li className="nom-change-more">Показаны первые {formatDisplayNumber(result.changes.length)} из {formatDisplayNumber(total)}</li>}
    </ul>}
  </>
}

// Что изменилось по сравнению с прошлой загрузкой (перечень РК, СУР, ТРОИС). byCode — ключ записи — код ТН ВЭД.
// У результатов, сохранённых до появления сравнения, changes нет — ничего не показываем.
function DataChangesResult({ changes, byCode }: { changes?: DataChanges; byCode: boolean }) {
  if (!changes) return null
  const total = changes.added + changes.removed + changes.changed
  return <>
    {ok(total === 0 ? 'По сравнению с прошлой загрузкой ничего не изменилось.'
      : `По сравнению с прошлой загрузкой: новых ${formatDisplayNumber(changes.added)}, удалено ${formatDisplayNumber(changes.removed)}, изменилось ${formatDisplayNumber(changes.changed)}.`)}
    {changes.list.length > 0 && <ul className="nom-changes">
      {changes.list.map((change) => {
        const detail = change.kind === 'changed' ? <><s>{change.old || '—'}</s> → {change.new || '—'}</> : (change.new ?? change.old ?? '')
        return <li key={change.key} className="nom-change">
          <span className={`badge ${changeTones[change.kind]} nom-change-kind`}>{changeLabels[change.kind]}</span>
          <code>{byCode ? formatCode(change.key) : change.key}</code>
          <span className="nom-change-text">{change.name ? <>{change.name}<small>{detail}</small></> : detail}</span>
        </li>
      })}
      {changes.list.length < total && <li className="nom-change-more">Показаны первые {formatDisplayNumber(changes.list.length)} из {formatDisplayNumber(total)}</li>}
    </ul>}
  </>
}

function AntiDumpingResult({ result }: { result: MeasureChanges }) {
  const rows = (['added', 'removed', 'changed'] as const).flatMap((kind) => result[kind].map((measure) => ({ kind, measure })))
  return <>
    {ok(`Действующих мер — ${result.measureCount}: новых ${result.added.length}, снято ${result.removed.length}, изменились ${result.changed.length}.`)}
    {rows.length > 0 && <ul className="nom-changes">{rows.map(({ kind, measure }) => <li key={`${kind}-${measure.number}`} className="nom-change">
      <span className={`badge ${changeTones[kind]} nom-change-kind`}>{{ added: 'Новая', removed: 'Снята', changed: 'Изменена' }[kind]}</span>
      <code>{measure.number}</code>
      <span className="nom-change-text">{measure.shortName}</span>
    </li>)}</ul>}
  </>
}

function trademarksText(result: TrademarkImport) {
  const notes = [
    `${formatDisplayNumber(result.excluded)} исключённых пропущено`,
    result.badLogos.length > 0 ? `логотипы не прочитались: ${result.badLogos.join(', ')}` : '',
    result.skipped.length > 0 ? `пропущены строки — ${result.skipped.join('; ')}` : '',
  ].filter(Boolean)
  return `Загружено ${formatDisplayNumber(result.summary.total)} действующих записей, из них ${formatDisplayNumber(result.summary.logos)} с логотипом; ${notes.join('; ')}. Логотипы без надписи ИИ подпишет в фоне.`
}

const sourceOptions: { value: DocumentsSource; title: string; text: string; staff: string }[] = [
  { value: 'tnved', title: 'Справка tnved.info', text: 'Меры по коду берутся со справки сайта tnved.info, как раньше.', staff: 'Ответ по справке tnved.info' },
  { value: 'both', title: 'Проверка локальной базы', text: 'Ответ по справке, а в фоне тот же код проверяется по локальной базе актов. Расхождения — в «Базе документов», вкладка «Сравнение».', staff: 'Ответ по справке tnved.info' },
  { value: 'local', title: 'Локальная база актов', text: 'Меры берутся из нашей базы нормативных актов с цитатами. Сайт tnved.info не открывается.', staff: 'Ответ по локальной базе' },
]

// Откуда «Документы для ввоза» берут меры. Одна настройка на всех сотрудников, действует со следующего запуска.
function DocumentsSourceCard() {
  const [source, setSource] = useState<DocumentsSource | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { documentsBaseApi.source().then((value) => setSource(value.source)).catch((reason) => setError(errorMessage(reason))) }, [])
  async function change(value: DocumentsSource) {
    if (value === source) return
    setBusy(true); setError('')
    try { setSource((await documentsBaseApi.setSource(value)).source) } catch (reason) { setError(errorMessage(reason)) } finally { setBusy(false) }
  }
  return <section className="card card-pad du-docsource" aria-labelledby="du-docsource-title">
    <div className="du-docsource-head">
      <b id="du-docsource-title">Источник «Документов для ввоза»</b>
      <span>Откуда берутся разрешительные документы и запреты по коду. Действует для всех сотрудников со следующего запуска.</span>
    </div>
    <div className="du-docsource-options" role="radiogroup" aria-labelledby="du-docsource-title">
      {sourceOptions.map((option) => <label key={option.value} className={source === option.value ? 'du-docsource-option active' : 'du-docsource-option'}>
        <input type="radio" name="documents-source" value={option.value} checked={source === option.value} disabled={busy || !source} onChange={() => void change(option.value)} />
        <span className="du-docsource-title">{option.title}{source === option.value && <i className="badge ok">Сейчас</i>}</span>
        <span className="du-docsource-text">{option.text}</span>
        <span className="du-docsource-staff">Сотрудник видит: {option.staff}</span>
      </label>)}
    </div>
    {fail(error)}
  </section>
}

// Какая модель отвечает сотрудникам и какая работает тенью; тень можно выключить. Уровень размышлений — по роли.
function AgentModelsCard() {
  const [roles, setRoles] = useState<ModelRoles | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { agentLogApi.models().then(setRoles).catch((reason) => setError(errorMessage(reason))) }, [])
  // models — выбор модели слота; роли (swapped, shadowEnabled) при этом передаём текущие.
  async function change(swapped: boolean, shadowEnabled: boolean, models?: { firstModel?: string; secondModel?: string }) {
    setBusy(true); setError('')
    try { setRoles(await agentLogApi.setModels(swapped, shadowEnabled, models)) } catch (reason) { setError(errorMessage(reason)) } finally { setBusy(false) }
  }
  const options = roles ? [
    { swapped: false, main: roles.first, shadow: roles.second, models: roles.firstModels, pick: (model: string) => ({ firstModel: model }) },
    ...(roles.second ? [{ swapped: true, main: roles.second, shadow: roles.first, models: roles.secondModels, pick: (model: string) => ({ secondModel: model }) }] : []),
  ] : []
  return <section className="card card-pad du-docsource" aria-labelledby="du-models-title">
    <div className="du-docsource-head">
      <b id="du-models-title">Модели ИИ-агента</b>
      <span>Основная отвечает сотрудникам и думает на уровне основной роли, тень — на уровне тени. Действует со следующего хода.</span>
    </div>
    <div className="du-docsource-options">
      {options.map((option) => <label key={String(option.swapped)} className={roles?.swapped === option.swapped ? 'du-docsource-option active' : 'du-docsource-option'}>
        <input type="radio" name="agent-main-model" checked={roles?.swapped === option.swapped} disabled={busy}
          onChange={() => roles && void change(option.swapped, roles.shadowEnabled)} />
        {/* Старый сервер не присылает список моделей — только показываем. Список внутри <label> радио не переключает. */}
        <span className="du-docsource-title">{option.models?.length ? 'Основная' : `Основная: ${option.main}`}{roles?.swapped === option.swapped && <i className="badge ok">Сейчас</i>}</span>
        {option.models?.length ? <select aria-label="Основная модель" value={option.main} disabled={busy}
          onChange={(event) => roles && void change(roles.swapped, roles.shadowEnabled, option.pick(event.target.value))}>
          {(!option.main || option.models.includes(option.main) ? option.models : [option.main, ...option.models]).map((model) =>
            <option key={model} value={model}>{priceAIModelTitles[model] ?? model}</option>)}
        </select> : null}
        <span className="du-docsource-text">{option.shadow ? `Тень: ${option.shadow}` : 'Второй модели нет'}</span>
        <span className="du-docsource-staff">Сотрудник видит: ответ {option.main}</span>
      </label>)}
      {roles && <label className={roles.shadowEnabled ? 'du-docsource-option active' : 'du-docsource-option'}>
        <input type="checkbox" checked={roles.shadowEnabled} disabled={busy || !roles.shadowAvailable}
          onChange={(event) => void change(roles.swapped, event.target.checked)} />
        <span className="du-docsource-title">Теневая модель{roles.shadowEnabled && <i className="badge ok">Работает</i>}</span>
        <span className="du-docsource-text">Подбирает тот же товар параллельно, сотрудник её не видит. Итоги — в «Журнале агента».</span>
        <span className="du-docsource-staff">{roles.shadowAvailable ? 'Расход — из бюджета тени' : 'Не настроена на сервере: нужны TNVED_AI_SHADOW_MODEL и бюджет'}</span>
      </label>}
    </div>
    {fail(error)}
  </section>
}

// Две модели разбора файла маркировок (каждую можно выключить) и модель кнопки «Оценить по фото». Действует со следующего запуска.
export function MarkingAICard() {
  const [settings, setSettings] = useState<MarkingAISettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { markingApi.aiSettings().then(setSettings).catch((reason) => setError(errorMessage(reason))) }, [])
  // models — выбор модели слота или настройки оценки по фото; переключатели при этом передаём текущие.
  async function change(firstEnabled: boolean, secondEnabled: boolean,
    models?: { firstModel?: string; secondModel?: string; photoEnabled?: boolean; photoModel?: string }) {
    setBusy(true); setError('')
    try { setSettings(await markingApi.changeAiSettings(firstEnabled, secondEnabled, models)) } catch (reason) { setError(errorMessage(reason)) } finally { setBusy(false) }
  }
  const slots = settings ? [
    { model: settings.first, label: 'Первая модель', title: 'Разбор файла · модель 1', toggle: (enabled: boolean) => change(enabled, settings.second.enabled),
      pick: (name: string) => change(settings.first.enabled, settings.second.enabled, { firstModel: name }) },
    { model: settings.second, label: 'Вторая модель', title: 'Разбор файла · модель 2', toggle: (enabled: boolean) => change(settings.first.enabled, enabled),
      pick: (name: string) => change(settings.first.enabled, settings.second.enabled, { secondModel: name }) },
  ] : []
  const photo = settings?.photo
  return <section className="card card-pad du-docsource" aria-labelledby="du-markingai-title">
    <div className="du-docsource-head">
      <b id="du-markingai-title">ИИ маркировок</b>
      <span>Разбор файла: обе модели включены — ответ принимается, когда они совпали; одна — решает она; обе выключены — всё спорное идёт человеку. Вид обуви и цвет по фото — отдельная кнопка в файле.</span>
    </div>
    <div className="du-docsource-options">
      {slots.map(({ model, label, title, toggle, pick }, index) => <label key={index} className={model.enabled ? 'du-docsource-option active' : 'du-docsource-option'}>
        <input type="checkbox" aria-label={label} checked={model.enabled} disabled={busy || !model.available} onChange={(event) => void toggle(event.target.checked)} />
        <span className="du-docsource-title">{title}{model.enabled && <i className="badge ok">Включена</i>}</span>
        {/* Старый сервер не присылает models — модель только показываем. Список внутри <label> галочку не переключает. */}
        {model.available && model.models?.length
          ? <select aria-label={`${label}: выбор`} value={model.name} disabled={busy} onChange={(event) => void pick(event.target.value)}>
            {(!model.name || model.models.includes(model.name) ? model.models : [model.name, ...model.models]).map((name) =>
              <option key={name} value={name}>{priceAIModelTitles[name] ?? name}</option>)}
          </select>
          : <span className="du-docsource-text">{priceAIModelTitles[model.name] ?? model.name}</span>}
        <span className="du-docsource-text">Отвечает на спорные ячейки при загрузке файла</span>
        {!model.available && <span className="du-docsource-staff">Недоступна: нет ключа</span>}
      </label>)}
      {/* Старый сервер photo не присылает — пункта нет. Галочка и список не блокируются по !available: выключить
          оценку и выбрать настроенную модель можно всегда. */}
      {settings && photo && <label className={photo.enabled ? 'du-docsource-option active' : 'du-docsource-option'}>
        <input type="checkbox" aria-label="Вид обуви и цвет по фото" checked={photo.enabled} disabled={busy}
          onChange={(event) => void change(settings.first.enabled, settings.second.enabled, { photoEnabled: event.target.checked, photoModel: photo.name })} />
        <span className="du-docsource-title">Вид обуви и цвет по фото{photo.enabled && <i className="badge ok">Включена</i>}</span>
        {photo.models?.length
          ? <select aria-label="Вид обуви и цвет по фото: выбор" value={photo.name} disabled={busy}
            onChange={(event) => void change(settings.first.enabled, settings.second.enabled, { photoEnabled: photo.enabled, photoModel: event.target.value })}>
            {(!photo.name || photo.models.includes(photo.name) ? photo.models : [photo.name, ...photo.models]).map((name) =>
              <option key={name} value={name}>{priceAIModelTitles[name] ?? name}</option>)}
          </select>
          : <span className="du-docsource-text">{priceAIModelTitles[photo.name] ?? photo.name}</span>}
        <span className="du-docsource-text">Кнопка «Оценить по фото» в файле маркировки</span>
        {!photo.available && <span className="du-docsource-staff">Недоступна: модель не настроена на сервере</span>}
      </label>}
    </div>
    {fail(error)}
  </section>
}

const priceAITitles: Record<PriceAIProvider, string> = { deepseek: 'DeepSeek', claude: 'Claude' }
const priceAIModelTitles: Record<string, string> = {
  'deepseek-flash': 'DeepSeek Flash', 'deepseek-v4-pro': 'DeepSeek Pro',
  'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-sonnet-5-6': 'Claude Sonnet 5.6', 'claude-opus-5-6': 'Claude Opus 5.6',
  // Прежние — могут остаться в переменных окружения сервера.
  'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-opus-5-5': 'Claude Opus 5.5',
}

// Какой ИИ даёт цены «По товарам» в подборе под кассу. Одна настройка на всех, действует со следующего подбора.
function PriceAICard() {
  const [settings, setSettings] = useState<PriceAISettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { pricingApi.priceAI().then(setSettings).catch((reason) => setError(errorMessage(reason))) }, [])
  // С model — сохранить модель провайдера и сделать его текущим.
  async function change(provider: PriceAIProvider, model?: string) {
    if (provider === settings?.provider && !model) return
    setBusy(true); setError('')
    try { setSettings(await pricingApi.setPriceAI(provider, model)) } catch (reason) { setError(errorMessage(reason)) } finally { setBusy(false) }
  }
  return <section className="card card-pad du-docsource" aria-labelledby="du-priceai-title">
    <div className="du-docsource-head">
      <b id="du-priceai-title">ИИ подбора цен</b>
      <span>Кто оценивает цену каждого товара при подборе «По товарам» под кассу. Действует для всех сотрудников со следующего подбора.</span>
    </div>
    <div className="du-docsource-options" role="radiogroup" aria-labelledby="du-priceai-title">
      {settings?.options.map((option) => <label key={option.provider} className={settings.provider === option.provider ? 'du-docsource-option active' : 'du-docsource-option'}>
        <input type="radio" name="price-ai" value={option.provider} checked={settings.provider === option.provider} disabled={busy || !option.available} onChange={() => void change(option.provider)} />
        <span className="du-docsource-title">{priceAITitles[option.provider]}{settings.provider === option.provider && <i className="badge ok">Сейчас</i>}</span>
        {/* Старый сервер не присылает models — модель только показываем. Список внутри <label>: клик по нему
            радио не переключает (интерактивный потомок метки), провайдера делает текущим сам выбор модели. */}
        {option.models?.length
          ? <select aria-label="Модель" value={option.model} disabled={busy || !option.available} onChange={(event) => void change(option.provider, event.target.value)}>
            {(!option.model || option.models.includes(option.model) ? option.models : [option.model, ...option.models]).map((model) =>
              <option key={model} value={model}>{priceAIModelTitles[model] ?? model}</option>)}
          </select>
          : <span className="du-docsource-text">Модель: {option.model || '—'}</span>}
        <span className="du-docsource-staff">{option.available ? 'Настроен на сервере' : 'Не настроен на сервере: нет ключа API'}</span>
      </label>)}
    </div>
    {fail(error)}
  </section>
}

function takeFile(event: ChangeEvent<HTMLInputElement>) {
  const file = event.target.files?.[0]
  event.target.value = ''
  return file
}

// Обновление данных из внешних источников в одном месте: номенклатура, перечень РК, антидемпинг, СУР, ТРОИС.
// Только администратор: загрузки и результаты сервер закрывает requireAdmin.
export function DataUpdatesPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [nomenclature, setNomenclature] = useState<NomenclatureImport | null>(null)
  const [kz, setKz] = useState<KzImport | null>(null)
  const [antiDumping, setAntiDumping] = useState<AntiDumpingImport | null>(null)
  const [trademarks, setTrademarks] = useState<TrademarkSummary | null>(null)
  const [tmSource, setTmSource] = useState<TrademarkSource | null>(null)
  const [utilFee, setUtilFee] = useState<UtilFeeCheck | null>(null)
  const [ufBusy, setUfBusy] = useState(false)
  const [last, setLast] = useState<Last>({})
  const [open, setOpen] = useState<Partial<Record<Dataset, boolean>>>({})
  const [error, setError] = useState('')

  const [nomBusy, setNomBusy] = useState('')
  const [nomError, setNomError] = useState('')
  const [nomRowErrors, setNomRowErrors] = useState<DirectoryImportResult['errors']>([])
  const [adBusy, setAdBusy] = useState(false)
  const [adError, setAdError] = useState('')
  const [tmBusy, setTmBusy] = useState('')
  const [tmError, setTmError] = useState('')

  // Новый результат заменяет прежний и сразу раскрывается.
  function remember<K extends Dataset>(dataset: K, result: Results[K]) {
    setLast((current) => ({ ...current, [dataset]: { result, updatedAt: new Date().toISOString(), updatedByName: user.name } }))
    setOpen((current) => ({ ...current, [dataset]: true }))
  }

  const loadNomenclature = () => nomenclatureApi.list({ q: '', offset: 0, limit: 1 })
    .then((page) => { setNomenclature(page.import); setKz(page.kzImport) })
  const kzUpload = useKzListUpload({ onImported: (result) => {
    remember('kz', result)
    void loadNomenclature().catch((reason) => setError(errorMessage(reason)))
  } })
  // Что изменилось в профилях СУР, считает и сохраняет сервер — после загрузки берём оттуда.
  const sir = useRiskIndicatorsUpload({ onUploaded: () => void loadSaved().then((saved) => {
    setLast((current) => ({ ...current, sir: saved.sir }))
    setOpen((current) => ({ ...current, sir: true }))
  }).catch((reason) => setError(errorMessage(reason))) })

  useEffect(() => {
    Promise.all([
      loadNomenclature(),
      antiDumpingApi.list().then((list) => setAntiDumping(list.import)),
      trademarksApi.list('', false, 0).then((body) => setTrademarks(body.summary)),
      loadSaved().then(setLast),
    ]).catch((reason) => setError(errorMessage(reason)))
    // Сайт КГД отвечает долго — отдельно, страница его не ждёт.
    trademarksApi.source().then(setTmSource).catch(() => setTmSource({ page: links.kgd, error: 'Сайт КГД не ответил' }))
    void checkUtilFee(false)
  }, [])

  async function uploadNomenclature(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event)
    if (!file) return
    setNomBusy('Загружаем…'); setNomError(''); setNomRowErrors([])
    try {
      const result = await nomenclatureApi.upload(file)
      setNomenclature({ ...result, importedByName: result.importedByName || user.name }); remember('nomenclature', result)
    } catch (reason) {
      setNomError(errorMessage(reason))
      setNomRowErrors((reason as { rows?: DirectoryImportResult['errors'] }).rows ?? [])
    } finally { setNomBusy('') }
  }

  async function refreshAntiDumping() {
    setAdBusy(true); setAdError('')
    try {
      await antiDumpingApi.refresh()
      // Что изменилось, считает и сохраняет сервер — берём оттуда.
      const [list, saved] = await Promise.all([antiDumpingApi.list(), loadSaved()])
      setAntiDumping(list.import)
      if (saved.antidumping) { setLast((current) => ({ ...current, antidumping: saved.antidumping })); setOpen((current) => ({ ...current, antidumping: true })) }
    } catch (reason) { setAdError(errorMessage(reason)) } finally { setAdBusy(false) }
  }

  // Редакции приказов утильсбора; fresh — «Проверить сейчас», мимо запомненного сервером ответа.
  async function checkUtilFee(fresh: boolean) {
    setUfBusy(true)
    try { setUtilFee(await request<UtilFeeCheck>(`/api/util-fee/sources${fresh ? '?fresh=1' : ''}`)) }
    catch { setUtilFee({ acts: [], checkedAt: new Date().toISOString() }) }
    finally { setUfBusy(false) }
  }

  async function uploadTrademarks(event: ChangeEvent<HTMLInputElement>) {
    const file = takeFile(event)
    if (!file) return
    setTmBusy('Загружаем…'); setTmError('')
    try {
      const result = await trademarksApi.upload(file)
      setTrademarks(result.summary); remember('trademarks', result)
    } catch (reason) { setTmError(errorMessage(reason)) } finally { setTmBusy('') }
  }

  // Ссылка в строке: раскрыть или скрыть результат последнего обновления.
  const toggle = (dataset: Dataset) => last[dataset] && <>{' · '}<button type="button" className="button-link" onClick={() => setOpen((current) => ({ ...current, [dataset]: !current[dataset] }))} aria-expanded={!!open[dataset]}>{open[dataset] ? 'Скрыть изменения' : 'Что изменилось'}</button></>
  const shown = <K extends Dataset>(dataset: K) => open[dataset] ? last[dataset]?.result : undefined

  const nomResult = shown('nomenclature')
  const kzResult = shown('kz')
  const adResult = shown('antidumping')
  const tmResult = shown('trademarks')
  // Только профили, которые ещё загружены (удалённый профиль не показываем), по номеру.
  const sirResults = Object.values(shown('sir') ?? {})
    .filter((result) => sir.profiles?.some((profile) => profile.number === result.profile.number))
    .sort((a, b) => a.profile.number.localeCompare(b.profile.number))
  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="dataUpdates" onLogout={onLogout} />
    <section className="directory-page du-page">
      <PageHead title="Обновление данных" subtitle="Когда обновлялись справочники, что изменилось в последний раз, где взять свежий файл и загрузка." />
      {fail(error)}

      <ul className="card du-list">
        <Row title="Номенклатура ТН ВЭД ЕАЭС" updatedAt={nomenclature?.importedAt}source={links.nomenclature} sourceTitle="Excel номенклатуры на tws.by"
          meta={<>{updated(nomenclature?.importedAt, nomenclature?.importedByName, nomenclature && codes(nomenclature.codeCount))}{toggle('nomenclature')}</>}
          action={<UploadButton busy={nomBusy} label="Загрузить .xlsx" accept=".xlsx" title="Excel с tws.by: заменяет номенклатуру целиком, покажет изменённые коды" onChange={(event) => void uploadNomenclature(event)} />}>
          {nomResult && <NomenclatureResult result={nomResult} />}
          {fail(nomError)}
          {nomRowErrors.length > 0 && <ul className="dir-transfer-errors">{nomRowErrors.map((item) => <li key={`${item.row}-${item.message}`}><b>Строка {item.row}</b> {item.message}</li>)}</ul>}
        </Row>

        <Row title="Перечень РК — ставки ниже ЕТТ" updatedAt={kz?.importedAt}source={links.kzList} sourceTitle="Сайт ЕЭК: «Применение ставок, отличных от ставок ЕТТ»"
          meta={<>{updated(kz?.importedAt, kz?.importedByName, kz && codes(kz.rowCount))}{toggle('kz')}</>}
          action={kzUpload.action}>
          {kzResult && <>{ok(kzImportText(kzResult))}<DataChangesResult changes={kzResult.changes} byCode /></>}
          {kzUpload.notes}
        </Row>

        <Row title="Антидемпинговые меры ЕАЭС" updatedAt={antiDumping?.source === 'seed' ? undefined : antiDumping?.importedAt}source={antiDumping?.registryUrl || links.antiDumping} sourceTitle="Реестр мер ЕЭК"
          meta={<>{antiDumping?.source === 'seed' ? 'С сайта ЕЭК ещё не обновлялось' : updated(antiDumping?.importedAt, antiDumping?.importedByName, antiDumping && `мер: ${antiDumping.measureCount}`)}{toggle('antidumping')}</>}
          action={<Button variant="secondary" onClick={() => void refreshAntiDumping()} loading={adBusy} loadingText="Обновляем…">Обновить с сайта ЕЭК</Button>}>
          {adResult && <AntiDumpingResult result={adResult} />}
          {fail(adError)}
        </Row>

        <Row title="СУР — индикаторы риска КГД" updatedAt={sir.updatedAt}source={links.kgd} sourceTitle="Сайт КГД: файлы «24_прил CN», «25_прил CN», «26_прил CN»"
          meta={<>{sir.meta}{toggle('sir')}</>} action={sir.action}>
          {sir.extra}
          {sirResults.map((result) => <div key={result.profile.number} className="du-sir-changes">
            <b>Профиль {result.profile.number}, <time dateTime={result.profile.importedAt}>{formatRuDate(result.profile.importedAt.slice(0, 10))}</time></b>
            <DataChangesResult changes={result.changes} byCode />
          </div>)}
        </Row>

        <Row title="ТРОИС — реестр интеллектуальной собственности" updatedAt={trademarks?.importedAt || undefined} source={tmSource?.page || links.kgd} sourceTitle="Сайт КГД: страница реестра ТРОИС"
          meta={<>{updated(trademarks?.importedAt || undefined, trademarks?.importedByName, trademarks && trademarks.total > 0 && `записей: ${formatDisplayNumber(trademarks.total)}`)}{trademarks && trademarkSourceNote(tmSource, trademarks.importedAt || undefined)}{toggle('trademarks')}</>}
          action={<UploadButton busy={tmBusy} label="Загрузить файл" accept=".xls,.xlsx" title="Файл КГД как есть (.xls), без пересохранения — так логотипы сохраняются в исходном качестве. Заменяет реестр целиком" onChange={(event) => void uploadTrademarks(event)} />}>
          {tmResult && <>{ok(trademarksText(tmResult))}<DataChangesResult changes={tmResult.changes} byCode={false} /></>}
          {fail(tmError)}
        </Row>

        <Row title="Утильсбор — приказы № 448 и № 689" source={utilFeeLink} sourceTitle="adilet: Методика расчёта утилизационного платежа, приказ № 448"
          status={!utilFee ? '' : utilFee.acts.length === 0 || utilFee.acts.some((act) => act.newer || act.failed) ? 'warn' : 'ok'}
          meta={utilFeeNote(utilFee)}
          action={<Button variant="secondary" onClick={() => void checkUtilFee(true)} loading={ufBusy} loadingText="Проверяем…">Проверить сейчас</Button>} />
      </ul>

      <DocumentsSourceCard />
      <AgentModelsCard />
      <MarkingAICard />
      <PriceAICard />
    </section>
  </main>
}
