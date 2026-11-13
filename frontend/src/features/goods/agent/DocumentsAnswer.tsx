import { ExternalIcon } from '@/shared/components/icons'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { LinkText } from '@/shared/components/LinkText/LinkText'
import { formatCode } from '@/shared/tnved/codes'
import { AgentDocument, AgentFollowUp, AgentMessage, AgentResult, DocumentKind } from './agentApi'
import { documentsShortText, documentsText, followUpChanges } from './answerCopy'
import { CopyAnswer } from './CopyAnswer'
import './documents.css'

// market — регламент без таможенного перечня: нужно для обращения на рынке, при оформлении не подтверждается.
const appliesLabels: Record<AgentDocument['applies'], string> = { yes: 'нужно', maybe: 'возможно', no: 'не относится', market: 'для рынка' }
// Условный выпуск — не документ, а возможность: «есть» или «нет».
const conditionalLabels: Record<AgentDocument['applies'], string> = { yes: 'есть', maybe: 'возможно', no: 'нет', market: 'нет' }
// Тон бейджа (.badge): «нужно» — зелёный, «возможно» — жёлтый, «не относится» — серый.
const appliesBadge: Record<AgentDocument['applies'], string> = { yes: 'badge ok', maybe: 'badge warn', no: 'badge', market: 'badge' }
// Вид документа коротко, как говорят в компании; other — без метки (мера названа в measure).
export const documentKindLabels: Record<DocumentKind, string> = { cc: 'СС', dc: 'ДС', sgr: 'СГР', conditional: 'Условный выпуск', other: '' }

// Кнопка «Документы для ввоза» на карточке кода (подходит / возможно) — в чате строки и справочнике.
export function DocumentsButton({ code, disabled, onClick }: { code: string; disabled: boolean; onClick: (code: string) => void }) {
  return <button type="button" className="secondary sm" onClick={() => onClick(code)} disabled={disabled}
    title="Агент прочитает справку по товару tnved.info и акты по ссылкам">Документы для ввоза</button>
}

// Идёт ли сейчас запуск по кнопке «Документы для ввоза»: последний запрос сотрудника — эта кнопка.
export function documentsRequested(messages: AgentMessage[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const kind = messages[index].kind
    if (kind === 'documents') return true
    if (kind === 'user' || kind === 'rerun' || kind === 'start' || kind === 'input') return false
  }
  return false
}

// Уже полученный ответ для кода — повторное нажатие просто прокручивает к нему.
export function scrollToDocuments(container: HTMLElement | null, code: string) {
  const answer = container?.querySelector<HTMLElement>(`[data-documents="${code}"]`)
  if (!answer) return false
  answer.scrollIntoView({ behavior: 'smooth', block: 'start' })
  answer.classList.remove('dl-flash')
  void answer.offsetWidth
  answer.classList.add('dl-flash')
  return true
}

// Замечания агентов — по строке на акт («[№299] …»); у старых ответов одна строка.
export function documentNotes(notes: string | undefined) {
  return (notes ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
}

// Ответ «Документы для ввоза»: резюме, меры «нужно» и «возможно» раскрыты (почему и наименование — сразу,
// цитата — по клику), неподходящие и замечания агентов — свёрнуты.
export function DocumentsAnswer({ result }: { result: AgentResult }) {
  const documents = result.documents ?? []
  const shown = [...documents.filter((item) => item.applies === 'yes'), ...documents.filter((item) => item.applies === 'maybe')]
  const market = documents.filter((item) => item.applies === 'market')
  const rejected = documents.filter((item) => item.applies === 'no')
  const notes = documentNotes(result.notes)
  return <section className="dl card card-pad" data-documents={result.documentsCode}>
    <header className="dl-head">
      <h3>Документы для ввоза</h3>
      {result.documentsCode && <CopyCode code={result.documentsCode} className="dl-code" />}
    </header>
    {result.description && <p className="dl-desc"><LinkText text={result.description} /></p>}
    {shown.length > 0 && <>
      <p className="dl-title">Документы и меры</p>
      <ul className="dl-list">{shown.map((item, index) => <DocumentRow key={index} item={item} open />)}</ul>
    </>}
    {market.length > 0 && <>
      <p className="dl-title">Для обращения на рынке — при таможенном оформлении не подтверждается</p>
      <ul className="dl-list">{market.map((item, index) => <DocumentRow key={index} item={item} open />)}</ul>
    </>}
    {documents.length === 0 && <p className="dl-empty">Мер для ввоза агент не нашёл — проверьте справку по ссылке в ходе поиска.</p>}
    {rejected.length > 0 && <details className="dl-more">
      <summary>Не относятся к товару ({rejected.length})</summary>
      <ul className="dl-list">{rejected.map((item, index) => <DocumentRow key={index} item={item} />)}</ul>
    </details>}
    {notes.length > 0 && <details className="dl-more">
      <summary>Замечания агентов ({notes.length})</summary>
      <ul className="dl-notes">{notes.map((line, index) => <li key={index}><LinkText text={line} /></li>)}</ul>
    </details>}
    {(result.linksRemoved ?? 0) > 0 && <p className="dl-notice">Программа убрала ссылки, которых не было на открытых страницах: {result.linksRemoved}.</p>}
    {result.quotesRemoved > 0 && <p className="dl-notice">Программа убрала основания-цитаты, которых нет в справке и актах: {result.quotesRemoved}.</p>}
    <p className="dl-disclaimer">Подсказка по справке tnved.info, перечням и актам — перед оформлением сверьте с актом.</p>
    <CopyAnswer short={documentsShortText(result)} full={documentsText(result)} />
  </section>
}

// Ответ на уточнение о документах или наименовании: меры прежнего ответа «Документы для ввоза» с решением
// при условиях из вопроса. Сверху — меры, решение по которым уточнение изменило (с прежним решением),
// остальные — свёрнуты под «Без изменений».
export function FollowUpDocuments({ followUp }: { followUp: AgentFollowUp }) {
  const { changed, same } = followUpChanges(followUp)
  if (changed.length === 0) return null
  return <div className="dl-follow">
    <p className="dl-title">Документы с учётом уточнения{followUp.documentsCode && ` · ${formatCode(followUp.documentsCode)}`}</p>
    <ul className="dl-list">{changed.map((item, index) => <DocumentRow key={index} item={item} open followUp />)}</ul>
    {same.length > 0 && <details className="dl-more">
      <summary>Без изменений ({same.length})</summary>
      <ul className="dl-list">{same.map((item, index) => <DocumentRow key={index} item={item} open followUp />)}</ul>
    </details>}
  </div>
}

// Заголовок меры — полностью, с большой буквы (и в сохранённых ответах).
const measureTitle = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

// Зелёная метка слева — коротко: вид документа (СС, ДС, СГР, условный выпуск), «Санэпиднадзор»
// или «Утильсбор» с тем, за что платёж (товар или упаковка).
export function documentBadge(item: Pick<AgentDocument, 'kind' | 'measure' | 'utilFee'>) {
  if (item.kind && documentKindLabels[item.kind]) return documentKindLabels[item.kind]
  if (/санитарно[-\s]*эпидемиолог|санэпид/i.test(item.measure)) return 'Санэпиднадзор'
  if (item.utilFee || /утилиз|утильсбор|расширенн\S* обязательств/i.test(item.measure)) return item.utilFee ? `Утильсбор ${item.utilFee}` : 'Утильсбор'
  return ''
}

// Подпись к пояснению меры: у «нужно» — почему, у «возможно» — что уточнить.
const requirementLabels: Record<AgentDocument['applies'], string> = { yes: 'Почему', maybe: 'Что уточнить', no: 'Почему нет', market: 'Почему' }
// В ответе на уточнение: «не нужно» вместо «не относится», у «возможно» — условие.
const followUpLabels: Record<AgentDocument['applies'], string> = { ...appliesLabels, maybe: 'зависит от товара', no: 'не нужно' }
const followUpRequirementLabels: Record<AgentDocument['applies'], string> = { ...requirementLabels, maybe: 'Условие', no: 'Почему' }

// Мера «нужно» или «возможно» (open) раскрыта: сразу видны почему и подсказка по наименованию, цитата-основание
// — по клику. Неподходящая — свёрнута до заголовка и акта; по нажатию — пояснение и цитата.
function DocumentRow({ item, open = false, followUp = false }: { item: AgentDocument; open?: boolean; followUp?: boolean }) {
  const head = <>
    <div className="dl-top">
      <b>{documentBadge(item) && <span className="dl-kind">{documentBadge(item)}</span>}{measureTitle(item.measure || item.act)}</b>
      <span className={appliesBadge[item.applies]}>{(item.kind === 'conditional' ? conditionalLabels : followUp ? followUpLabels : appliesLabels)[item.applies]}</span>
    </div>
    {followUp && item.was && <span className="dl-was">было: {(item.kind === 'conditional' ? conditionalLabels : appliesLabels)[item.was]}</span>}
    {item.act && item.measure && (item.url
      ? <a className="dl-act" href={item.url} target="_blank" rel="noreferrer">{item.act} <ExternalIcon size={14} className="goods-inline-icon" /></a>
      : <span className="dl-act">{item.act}</span>)}
    {!item.measure && item.url && <a className="dl-act" href={item.url} target="_blank" rel="noreferrer">Открыть акт <ExternalIcon size={14} className="goods-inline-icon" /></a>}
  </>
  const basis = item.basis && <blockquote className="dl-basis">{item.basis}<cite>основание: {item.basisSource || 'справка или акт'}</cite></blockquote>
  if (open) {
    return <li className={`dl-item dl-open ${item.applies}`}>
      {head}
      {item.requirement && <p className="dl-req"><b>{(followUp ? followUpRequirementLabels : requirementLabels)[item.applies]}:</b> <LinkText text={item.requirement} /></p>}
      {item.nameHint && <p className="dl-name"><b>Наименование:</b> <LinkText text={item.nameHint} /></p>}
      {basis && <details className="dl-quote"><summary>Цитата из справки или акта</summary>{basis}</details>}
    </li>
  }
  if (!item.requirement && !item.basis && !item.nameHint) return <li className={`dl-item ${item.applies}`}>{head}</li>
  return <li>
    <details className={`dl-item ${item.applies}`}>
      <summary>{head}</summary>
      {item.requirement && <p className="dl-req"><LinkText text={item.requirement} /></p>}
      {basis}
      {item.nameHint && <p className="dl-name"><b>Наименование:</b> <LinkText text={item.nameHint} /></p>}
    </details>
  </li>
}
