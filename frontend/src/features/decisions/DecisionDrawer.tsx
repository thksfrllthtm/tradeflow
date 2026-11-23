import { ReactNode, useEffect, useState } from 'react'
import { ExternalIcon, SaveIcon } from '@/shared/components/icons'
import { errorMessage } from '@/shared/lib/errorMessage'
import { Button } from '@/shared/components/Button/Button'
import { Alert } from '@/shared/components/Alert/Alert'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { formatRuDate } from '@/shared/lib/dates'
import { decisionSourceLabels, decisionsApi } from './decisionsApi'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { nameParts, formatCode } from '@/shared/tnved/codes'
import { CodeDecision, PhotoFeatures, decisionStatusLabels, decisionStatusTones } from '@/shared/tnved/decisions'
import { CopyButton } from '@/shared/components/CopyCode/CopyButton'
import { agentApi, SavedDocuments } from '@/features/goods/agent/agentApi'
import { DocumentsAnswer } from '@/features/goods/agent/DocumentsAnswer'

type Props = {
  id: number
  admin: boolean
  onClose: () => void
  onChanged: (decision: CodeDecision | null) => void
}

// Карточка записи базы решений читается сверху вниз как ответ на вопрос «что это за товар и какой у него
// код»: в шапке — статус и кто/когда; сводка — фото, справа наименование, код, цена и нетто (каждое значение
// один раз); «Номенклатура и декларация» — строка номенклатуры со ставками, наименование для декларации и
// обоснование; затем отвергнутые коды, заметка и в самом низу описание фото от ИИ. Администратор правит поля прямо в
// карточке, остальные читают и копируют (права проверяет сервер: requireAdmin).
export function DecisionDrawer({ id, admin, onClose, onChanged }: Props) {
  const [decision, setDecision] = useState<CodeDecision | null>(null)
  const [code, setCode] = useState('')
  const [finalName, setFinalName] = useState('')
  const [invoiceName, setInvoiceName] = useState('')
  const [price, setPrice] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  // Какое действие идёт: на его кнопке — спиннер, остальные недоступны.
  const [pending, setPending] = useState<'remove' | 'reject' | 'update' | 'verify' | null>(null)
  const confirm = useConfirm()
  const busy = pending !== null
  const [error, setError] = useState('')
  // Фото открываются здесь же: data:-адрес Chrome не даёт открыть в новой вкладке.
  const [photoIndex, setPhotoIndex] = useState<number | null>(null)
  // Последний ответ «Документы для ввоза» по коду записи (null — ответа по коду ещё не было).
  const [savedDocuments, setSavedDocuments] = useState<SavedDocuments | null>(null)

  const decisionCode = decision?.code ?? ''
  useEffect(() => {
    let active = true
    setSavedDocuments(null)
    if (!decisionCode) return
    agentApi.savedDocuments(decisionCode).then((value) => { if (active) setSavedDocuments(value) }).catch(() => undefined)
    return () => { active = false }
  }, [decisionCode])

  useEffect(() => {
    let active = true
    decisionsApi.get(id).then((value) => {
      if (!active) return
      setDecision(value); setCode(formatCode(value.code)); setFinalName(value.finalName); setInvoiceName(value.invoiceName); setPrice(value.unitPriceUsd.replace('.', ',')); setReason(value.reason); setNote(value.note)
    }).catch((reason) => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [id])

  const edit = () => ({ code: code.replace(/\D/g, ''), finalName, invoiceName, unitPriceUsd: price, reason, note })
  const codeValid = /^\d{10}$/.test(code.replace(/\D/g, ''))
  // Цена — неотрицательное число с точкой или запятой; пусто — цены нет. Окончательно проверяет сервер.
  const priceValid = /^\s*(\d+([.,]\d+)?)?\s*$/.test(price)
  const canSave = codeValid && priceValid

  async function run(kind: NonNullable<typeof pending>, action: () => Promise<CodeDecision | void>, closeAfter = false) {
    setPending(kind); setError('')
    try {
      const result = await action()
      if (result) {
        setDecision(result); setCode(formatCode(result.code)); setPrice(result.unitPriceUsd.replace('.', ','))
      }
      onChanged(result ?? null)
      if (closeAfter) onClose()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setPending(null)
    }
  }

  const agentChanged = decision?.agentCode && decision.agentCode !== code.replace(/\D/g, '')
  const title = decision?.invoiceName || decision?.supplierName || decision?.finalName || ''

  // В шапке видны только статус и кто/когда: наименование и код — в сводке ниже, без повторов.
  // Наименование в заголовке скрыто визуально — оно даёт панели доступное имя.
  const head = <>
    <span className="dc-head-name">{title || 'Запись базы решений'}</span>
    {decision
      ? <span className="dc-head-meta">
        <span className={`badge ${decisionStatusTones[decision.status]} dc-status ${decision.status}`}>{decisionStatusLabels[decision.status]}</span>
        <span>{decisionSourceLabels[decision.source]}{decision.createdByName && ` · ${decision.createdByName}`} · <time dateTime={decision.createdAt}>{formatRuDate(decision.createdAt.slice(0, 10))}</time></span>
        {decision.verifiedByName && decision.verifiedAt && <span>проверил {decision.verifiedByName} · <time dateTime={decision.verifiedAt}>{formatRuDate(decision.verifiedAt.slice(0, 10))}</time></span>}
      </span>
      : <span className="dc-head-meta">Загружаем…</span>}
  </>
  const footer = admin && decision ? <>
    <Button variant="danger" className="dc-delete" onClick={async () => { if (await confirm({ title: 'Удалить запись из базы решений?', action: 'Удалить', danger: true })) void run('remove', () => decisionsApi.remove(decision.id), true) }} disabled={busy} loading={pending === 'remove'}>Удалить</Button>
    {decision.status !== 'rejected' && <Button variant="secondary" onClick={() => void run('reject', () => decisionsApi.reject(decision.id, note))} disabled={busy} loading={pending === 'reject'}>Отклонить</Button>}
    {decision.status !== 'verified' && <Button variant="secondary" onClick={() => void run('update', () => decisionsApi.update(decision.id, edit()))} disabled={busy || !canSave} loading={pending === 'update'} icon={<SaveIcon />}>Сохранить без проверки</Button>}
    <Button onClick={() => void run('verify', () => decisionsApi.verify(decision.id, edit()))} disabled={busy || !canSave} loading={pending === 'verify'} icon={decision.status === 'verified' ? <SaveIcon /> : undefined}>{decision.status === 'verified' ? 'Сохранить' : 'Отметить «Проверено»'}</Button>
  </> : undefined

  // Пока открыто фото, Esc закрывает только его (у просмотра фото свой обработчик Esc).
  return <>
    <Drawer title={head} className="dc-drawer" footer={footer} onClose={onClose}>
        {error && <Alert>{error}</Alert>}
        {decision && <>
          {/* Сводка: фото, справа наименование, под ним код, цена и нетто — всё копируется.
              Наименование, код и цену администратор правит здесь же, сохраняется кнопкой внизу. */}
          <section className="drawer-section dc-product">
            {decision.photos.length > 0 && <div className="dc-photos">{decision.photos.map((photo, index) => <button key={index} type="button" className="dc-photo" onClick={() => setPhotoIndex(index)} data-tip="Открыть фото крупно"><img src={photo} alt={`Фото ${index + 1}`} /></button>)}</div>}
            <div className="dc-summary">
              <div className="dc-summary-name">
                {(admin ? invoiceName : title).trim() && <CopyButton text={admin ? invoiceName : title} label="наименование" />}
                {admin
                  ? <textarea className="dc-inline-input" rows={2} value={invoiceName} onChange={(event) => setInvoiceName(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }}
                    placeholder={decision.supplierName || decision.finalName || 'Наименование не заполнено'} aria-label="Наименование из инвойса" />
                  : <span>{title || 'Без наименования'}</span>}
              </div>
              <dl className="dc-stats">
                <div><dt>Код ТН ВЭД</dt><dd>
                  {admin
                    ? <>{codeValid && <CopyButton text={code.replace(/\D/g, '')} label="код" />}
                      <input className="dc-inline-input dc-code-inline" value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" aria-label="Код ТН ВЭД" aria-invalid={!codeValid || undefined} /></>
                    : <CopyCode code={decision.code} />}
                </dd>{!codeValid && <span className="field-error">Код — 10 цифр</span>}</div>
                <div><dt>Цена за 1 шт</dt><dd>
                  {price.trim() && priceValid && <CopyButton text={price.trim().replace('.', ',')} label="цену" />}
                  {admin
                    ? <input className="dc-inline-input dc-price-input" value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" placeholder="—" aria-label="Цена за 1 шт, USD" aria-invalid={!priceValid || undefined} />
                    : <span>{decision.unitPriceUsd.replace('.', ',') || '—'}</span>}
                  <span className="dc-unit">USD</span>
                </dd>{!priceValid && <span className="field-error">Число, например 0,5</span>}</div>
                {decision.unitNetKg && <div><dt>Нетто 1 шт</dt><dd>{decision.unitNetKg}<span className="dc-unit">кг</span></dd></div>}
              </dl>
            </div>
          </section>

          <section className="drawer-section">
            <h3>Номенклатура и декларация</h3>
            {decision.nomenclature
              ? <div className="dc-nomen">
                <span className="dc-nomen-name">{nameParts(decision.nomenclature.name).slice(-2).join(' › ')}</span>
                <span className="dc-nomen-rates">Пошлина ЕТТ <b>{decision.nomenclature.tariffText || 'не указана'}</b> · НДС <b>{decision.nomenclature.vatPercent}%</b>
                  {decision.nomenclature.detailsUrl && <a href={decision.nomenclature.detailsUrl} target="_blank" rel="noreferrer">Подробнее<ExternalIcon size={14} /></a>}</span>
              </div>
              : <p className="dc-nomen warn">Кода нет в текущей номенклатуре ТН ВЭД ЕАЭС.</p>}
            {decision.agentCode && <p className={decision.agentCorrect === false || agentChanged ? 'dc-warn dc-agent' : 'dc-sub dc-agent'}>
              ИИ предлагал <code>{formatCode(decision.agentCode)}</code>{decision.agentCorrect === true ? ' — верно' : decision.agentCorrect === false ? ' — администратор исправил' : agentChanged ? ' — при проверке будет отмечено, что ИИ ошибся' : ''}
            </p>}
            <Field label="Наименование для декларации" hint={admin ? 'рус / кит, как пишется в графе 31' : ''} copy={admin ? finalName : decision.finalName} copyLabel="наименование" empty={!admin && !decision.finalName}>
              {admin ? <textarea rows={2} value={finalName} onChange={(event) => setFinalName(event.target.value)} placeholder="Не заполнено" aria-label="Наименование для декларации" /> : <p className="dc-value">{decision.finalName}</p>}
            </Field>
            {(admin || decision.reason || decision.quote) && <Field label="Почему этот код" hint={admin ? 'признак товара, который решил выбор' : ''} copy={admin ? reason : decision.reason} copyLabel="обоснование" empty={!admin && !decision.reason && !decision.quote}>
              {admin ? <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Не заполнено" aria-label="Почему этот код" /> : decision.reason ? <p className="dc-value">{decision.reason}</p> : null}
              {decision.quote && <blockquote className="dc-quote">{decision.quote}</blockquote>}
            </Field>}
          </section>

          {decision.rejectedCodes.length > 0 && <section className="drawer-section">
            <h3>Рассматривались и не подошли</h3>
            <ul className="dc-rejected">{decision.rejectedCodes.map((item) => <li key={item.code}><code>{formatCode(item.code)}</code><span>{item.why}</span></li>)}</ul>
          </section>}

          {savedDocuments && <section className="drawer-section">
            <h3>Документы для ввоза</h3>
            <p className="dc-sub">Ответ агента от <time dateTime={savedDocuments.savedAt}>{formatRuDate(savedDocuments.savedAt)}</time>{savedDocuments.product ? ` по товару «${savedDocuments.product}»` : ''} — для другого товара под этим кодом меры могут отличаться.</p>
            <DocumentsAnswer result={savedDocuments} />
          </section>}

          {(admin || decision.note) && <section className="drawer-section">
            <h3>Заметка</h3>
            <Field label="" hint={admin ? 'откуда запись, чем подтверждён код' : ''} copy={admin ? note : decision.note} copyLabel="заметку">
              {admin ? <textarea rows={4} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Не заполнено" aria-label="Заметка" /> : <p className="dc-value dc-note">{decision.note}</p>}
            </Field>
          </section>}

          {/* Справочное: нужно для поиска похожих товаров, поэтому в самом низу. */}
          {decision.photos.length > 0 && <section className="drawer-section">
            <h3>Описание фото от ИИ</h3>
            {decision.photoFeatures
              ? <PhotoDescription features={decision.photoFeatures} />
              : <p className="dc-muted">ИИ составит описание в течение нескольких минут.</p>}
          </section>}
        </>}
    </Drawer>
    {photoIndex !== null && decision && decision.photos.length > 0 && <PhotoLightbox photos={decision.photos} startIndex={photoIndex} onClose={() => setPhotoIndex(null)} />}
  </>
}

// Описание фото от ИИ по полям: подпись слева, значение справа. Пустые поля не показываются.
function PhotoDescription({ features }: { features: PhotoFeatures }) {
  const list = (values?: string[]) => (values ?? []).filter(Boolean).join(', ')
  const rows: [string, string][] = [
    ['Вид', features.kind],
    ['Также', list(features.synonyms)],
    ['Назначение', features.purpose ?? ''],
    ['Материал', list(features.material)],
    ['Форма', list(features.shape)],
    ['Особенности', list(features.features)],
    ['Цвет', list(features.color)],
  ]
  return <div className="dc-desc-wrap">
    <dl className="dc-desc" aria-label="Описание фото от ИИ">
      {rows.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    <p className="dc-desc-note">Нужно для поиска похожих товаров</p>
  </div>
}

// Строка карточки: «копировать» и подпись (и подсказка администратору), под ними значение —
// текст или поле. empty — значения нет: серый прочерк, копировать нечего.
function Field({ label, hint, copy, copyLabel, empty, children }: { label: string; hint?: string; copy: string; copyLabel: string; empty?: boolean; children: ReactNode }) {
  return <div className="dc-field">
    {(label || hint || (!empty && copy.trim())) && <div className="dc-field-head">{!empty && copy.trim() && <CopyButton text={copy} label={copyLabel} />}<span>{label}{hint && <small>{hint}</small>}</span></div>}
    {empty ? <p className="dc-value dc-none">—</p> : children}
  </div>
}
