import { RefObject, useEffect, useMemo, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { ChevronDownIcon, ChevronUpIcon, ExternalIcon, ShareIcon } from '@/shared/components/icons'
import { plural } from '@/shared/lib/plural'
import { formatCode } from '@/shared/tnved/codes'
import { TrademarkHits } from '@/shared/trademarks/TrademarkHits'
import { AgentMessage, AgentResult, AgentSession, BrandCheck } from '@/features/goods/agent/agentApi'
import { brandShortText, brandText } from '@/features/goods/agent/answerCopy'
import { AnswerActions, CopyAnswer } from '@/features/goods/agent/CopyAnswer'
import { DocumentsAnswer, documentsRequested } from '@/features/goods/agent/DocumentsAnswer'
import { toolIcons } from '@/features/goods/agent/toolIcons'
import { Answer } from './Answer'
import { authorName, initial, isWorking } from './chatSession'


// Ответ «/троис»: какие бренды и рисунки ИИ увидел на фото и знаки реестра (или что их нет).
function BrandAnswer({ result, withPhotos }: { result: BrandCheck; withPhotos: boolean }) {
  return <>
    <div className="card card-pad-lg rc-answer">
      {withPhotos && <p className="rc-answer-text">{result.brands.length > 0 ? <>На фото: <b>{result.brands.join(', ')}</b></> : 'На фото брендов не видно.'}</p>}
      {result.pictures.length > 0 && <p className="rc-answer-text">Рисунок на знаке: <b>{result.pictures.join(', ')}</b></p>}
      {result.compared > 0 && <p className="rc-note">Фото сверено с {result.compared} {plural(result.compared, 'логотипом', 'логотипами', 'логотипами')} реестра: с похожим рисунком и той же группы товаров.</p>}
      {result.photoNote && <p className="rc-note">{result.photoNote}</p>}
      {result.textNote && <p className="rc-note">{result.textNote}</p>}
      {result.hits.length > 0 ? <>
        <TrademarkHits hits={result.hits} />
        <p className="rc-note">Решение за декларантом: совпадение — повод проверить, нужен ли товарный знак и согласие правообладателя.</p>
      </> : (result.possible?.length ?? 0) > 0
        ? <p className="rc-answer-text">В реестре ТРОИС точного совпадения нет, но есть похожие написания — посмотрите ниже.</p>
        : <p className="rc-answer-text">В реестре ТРОИС по написанию не найдено: ни этого знака, ни отличающихся на одну букву. Это не значит, что знака нет у правообладателя.</p>}
      {result.possible && <TrademarkHits hits={result.possible} possible />}
      <CopyAnswer short={brandShortText(result)} full={brandText(result)} />
    </div>
  </>
}

// Разговор: вопрос сотрудника, что нашлось в базе, ход поиска, вопросы агента, ответ.
// onShare — «Поделиться с сотрудником» в строке копирования последнего ответа (нет — вопрос чужой или агент ищет).
type ThreadProps = { session: AgentSession; onPhoto: (photos: string[], index: number) => void; documentsDisabled: boolean; onDocuments: (code: string) => void; onShare?: () => void }

export function Thread({ session, onPhoto, documentsDisabled, onDocuments, onShare }: ThreadProps) {
  const photos = session.photos ?? []
  const blocks = useMemo(() => threadBlocks(session.messages), [session.messages])
  const working = isWorking(session)
  let lastAnswer = -1
  blocks.forEach((block, index) => { if (block.type !== 'steps' && (block.message.kind === 'result' || block.message.kind === 'trademarks')) lastAnswer = index })
  const share = onShare && <button type="button" className="share" onClick={onShare} title="Открыть вопрос коллеге: он увидит его в своей истории и сможет только читать">
    <ShareIcon size={14} />
    Поделиться с сотрудником</button>
  return <>
    {session.shared && <div className="card card-pad rc-shared-banner" role="note">
      <span className="rc-shared-avatar" aria-hidden="true">{initial(session.sharedBy)}</span>
      <span><b>Чат {authorName(session.sharedBy)}</b><small>Открыт вам для просмотра — уточнять и перезапускать может только автор</small></span>
    </div>}
    {blocks.map((block, index) => <AnswerActions.Provider key={block.type === 'steps' ? `steps-${block.messages[0].id}` : block.message.id} value={index === lastAnswer ? share : null}>
      {block.type === 'message' && turnLabel(block.message) && <span className="rc-anchor" data-turn={block.message.id} />}
      {(() => {
      if (block.type === 'steps') return <Steps key={`steps-${block.messages[0].id}`} messages={block.messages} live={working && index === blocks.length - 1} />
      const message = block.message
      switch (message.kind) {
        case 'input': return <div key={message.id} className="rc-user">
          {session.shared && <small className="rc-user-author">{session.sharedBy || 'Коллега'}</small>}
          {photos.length > 0 && <div className="rc-user-photos">{photos.map((photo, at) => <button key={at} type="button" onClick={() => onPhoto(photos, at)} aria-label="Открыть фото крупно"><img src={photo} alt="" /></button>)}</div>}
          {session.trademarkCheck ? <p>Проверка по ТРОИС{message.content.item.name && ` · ${message.content.item.name}`}</p>
            : message.content.item.name && <p>{message.content.item.name}</p>}
        </div>
        case 'trademarks': return <BrandAnswer key={message.id} result={message.content} withPhotos={photos.length > 0} />
        case 'user': return <div key={message.id} className="rc-user">{session.shared && <small className="rc-user-author">{session.sharedBy || 'Коллега'}</small>}<p>{message.content.text}</p></div>
        case 'documents': return <div key={message.id} className="rc-user"><p>Документы для ввоза · <code>{formatCode(message.content.code)}</code></p></div>
        case 'question': return <div key={message.id} className="rc-bot rc-question"><b>Уточните</b>{message.content.text}</div>
        case 'match': return message.content.matches.length > 0 ? <BaseHits key={message.id} items={message.content.matches.map((match) => ({ id: match.decision.id, code: match.decision.code, name: match.decision.finalName || match.decision.invoiceName, thumb: match.decision.thumb, note: match.byPhoto ? 'то же фото' : 'то же наименование', verified: match.decision.status === 'verified' }))} title="Этот товар уже оформляли" /> : null
        // Только записи, которые сверка фото подтвердила («тот же», «похожий»): похожесть по описанию без
        // сверки приводила мультиметр к салфеткам.
        case 'similar': {
          const confirmed = message.content.matches.filter((match) => match.verdict === 'same' || match.verdict === 'similar')
          return confirmed.length > 0 ? <BaseHits key={message.id} items={confirmed.map((match) => ({ id: match.decision.id, code: match.decision.code, name: match.decision.finalName || match.decision.invoiceName, thumb: match.decision.thumb, note: match.verdict === 'same' ? `тот же товар · ${match.score}%` : `похожий · ${match.score}%`, verified: match.decision.status === 'verified' }))} title="Похожие товары в базе решений" /> : null
        }
        case 'result': return message.content.documentsCode ? <DocumentsAnswer key={message.id} result={message.content} />
          : <Answer key={message.id} sessionId={session?.id ?? 0} result={message.content} previous={block.previous} documentsDisabled={documentsDisabled} onDocuments={onDocuments} />
        case 'notice': return <Alert key={message.id} tone="info">{message.content.text}</Alert>
        case 'error': return <Alert key={message.id}
          action={block.retryDocuments && <button type="button" className="secondary sm" onClick={() => onDocuments(block.retryDocuments!)} disabled={documentsDisabled}>Повторить</button>}>
          {message.content.message}
        </Alert>
        case 'rerun': return <p key={message.id} className="rc-divider"><span>заново</span></p>
        default: return null
      }
    })()}</AnswerActions.Provider>)}
    {session.status === 'searching' && <p className="rc-typing"><span className="typing"><i /><i /><i /></span> ищу в базе решений…</p>}
    {session.status === 'running' && <p className="rc-typing"><span className="typing"><i /><i /><i /></span> {documentsRequested(session.messages) ? 'агенты разбирают справку и перечни параллельно…' : 'агент ищет код…'}</p>}
  </>
}

// Этап разговора для навигации справа: что это (title), суть (text или code) и цвет (tone). null — не этап.
type Turn = { tone: 'ask' | 'clarify' | 'answer' | 'docs'; title: string; text?: string; code?: string }

function turnLabel(message: AgentMessage): Turn | null {
  switch (message.kind) {
    case 'input': return { tone: 'ask', title: 'Вопрос', text: message.content.item.name || 'Фото товара' }
    case 'user': return { tone: 'ask', title: 'Уточнение', text: message.content.text }
    case 'question': return { tone: 'clarify', title: 'Агент спрашивает', text: message.content.text }
    case 'documents': return { tone: 'docs', title: 'Запрос документов для ввоза', code: message.content.code }
    case 'result': return message.content.documentsCode
      ? { tone: 'docs', title: 'Ответ: документы для ввоза', code: message.content.documentsCode }
      : message.content.followUp ? { tone: 'answer', title: 'Ответ на уточнение', text: message.content.description }
      : { tone: 'answer', title: 'Ответ: код ТН ВЭД', code: message.content.candidates[0]?.code, text: message.content.candidates[0] ? undefined : 'код не подобран' }
    case 'trademarks': return { tone: 'answer', title: 'Ответ: проверка ТРОИС', text: message.content.hits.length > 0 ? `найдено знаков: ${message.content.hits.length}` : 'знаков не найдено' }
    default: return null
  }
}

// Полоса этапов у правого края ленты: наведение — подписи, клик — прокрутка к этапу, текущий подсвечен.
export function ThreadNav({ session, threadRef }: { session: AgentSession; threadRef: RefObject<HTMLDivElement | null> }) {
  const turns = useMemo(() => session.messages.flatMap((message) => {
    const turn = turnLabel(message)
    return turn ? [{ id: message.id, ...turn }] : []
  }), [session.messages])
  const [active, setActive] = useState(0)
  useEffect(() => {
    const thread = threadRef.current
    if (!thread) return
    const update = () => {
      const top = thread.getBoundingClientRect().top + 40
      let current = 0
      thread.querySelectorAll<HTMLElement>('[data-turn]').forEach((anchor) => { if (anchor.getBoundingClientRect().top <= top) current = Number(anchor.dataset.turn) })
      setActive(current)
    }
    update()
    thread.addEventListener('scroll', update, { passive: true })
    return () => thread.removeEventListener('scroll', update)
  }, [threadRef, turns])
  if (turns.length < 3) return null
  const jump = (id: number) => threadRef.current?.querySelector(`[data-turn="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  return <nav className="rc-nav" aria-label="Этапы разговора">
    <p className="rc-nav-title">Этапы разговора</p>
    {turns.map((turn) => <button key={turn.id} type="button" className={turn.id === active ? `${turn.tone} active` : turn.tone} onClick={() => jump(turn.id)} aria-current={turn.id === active || undefined} title={turn.text}>
      <i aria-hidden="true" />
      <span><small>{turn.title}</small>{turn.code ? <code>{formatCode(turn.code)}</code> : <b>{turn.text}</b>}</span>
    </button>)}
  </nav>
}

// previous — прошлый ответ в разговоре: с ним сравниваются коды ответа на уточнение. retryDocuments — у
// ошибки запроса «Документы для ввоза»: код для кнопки «Повторить».
type Block = { type: 'steps'; messages: AgentMessage[] } | { type: 'message'; message: AgentMessage; previous?: AgentResult; retryDocuments?: string }

function threadBlocks(messages: AgentMessage[]): Block[] {
  const blocks: Block[] = []
  let previous: AgentResult | undefined
  let documents = ''
  for (const message of messages) {
    if (message.kind === 'documents') documents = message.content.code
    else if (message.kind === 'user' || message.kind === 'rerun' || message.kind === 'result') documents = ''
    if (message.kind === 'error') {
      blocks.push({ type: 'message', message, retryDocuments: documents || undefined })
      continue
    }
    if (message.kind === 'result') {
      blocks.push({ type: 'message', message, previous })
      // Ответ про документы — не ответ о коде: следующее уточнение сравнивается с прежним.
      if (!message.content.documentsCode) previous = message.content
      continue
    }
    if (message.kind === 'rerun') previous = undefined
    if (message.kind === 'start') continue
    if (message.kind === 'tool' || message.kind === 'text') {
      const last = blocks[blocks.length - 1]
      if (last?.type === 'steps') last.messages.push(message)
      else blocks.push({ type: 'steps', messages: [message] })
      continue
    }
    blocks.push({ type: 'message', message })
  }
  return blocks
}

function Steps({ messages, live }: { messages: AgentMessage[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  const count = messages.filter((message) => message.kind === 'tool').length
  const expanded = open || live
  return <div className={expanded ? 'rc-steps open' : 'rc-steps'}>
    <button type="button" className="chip-button" onClick={() => setOpen((value) => !value)} disabled={live} aria-expanded={expanded}>
      Ход поиска · {count} {count === 1 ? 'шаг' : count > 1 && count < 5 ? 'шага' : 'шагов'}{!live && (expanded ? <ChevronUpIcon size={14} /> : <ChevronDownIcon size={14} />)}
    </button>
    {expanded && <ol>{messages.map((message) => message.kind === 'tool'
      ? <li key={message.id} className={[message.content.failed && 'failed', (message.content.tool === 'photo' || message.content.tool === 'look_at_photo') && 'block'].filter(Boolean).join(' ') || undefined}><span aria-hidden="true">{toolIcons[message.content.tool] ?? '•'}</span>{message.content.label}<small>{message.content.detail}</small>{message.content.url && <a href={message.content.url} target="_blank" rel="noreferrer" aria-label="Открыть источник" data-tip="Открыть источник"><ExternalIcon size={14} /></a>}</li>
      : message.kind === 'text' ? <li key={message.id} className="thought">{message.content.text}</li> : null)}</ol>}
  </div>
}

type Hit = { id: number; code: string; name: string; thumb: string; note: string; verified: boolean }

function BaseHits({ title, items }: { title: string; items: Hit[] }) {
  return <div className="card card-pad rc-base">
    <p className="rc-base-title">{title}</p>
    {items.map((item) => <div key={item.id} className="rc-base-row">
      {item.thumb ? <img src={item.thumb} alt="" /> : <span className="rc-base-nophoto" aria-hidden="true" />}
      <div>
        <CopyCode code={item.code} className="rc-code" />
        <span className="rc-base-name">{item.name}</span>
      </div>
      <small>{item.verified ? 'проверено' : 'не проверено'} · {item.note}</small>
    </div>)}
  </div>
}
