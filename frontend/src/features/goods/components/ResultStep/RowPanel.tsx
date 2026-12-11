import { ReactNode, useRef } from 'react'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { useEscape } from '@/shared/hooks/useEscape'
import { useFocusTrap } from '@/shared/hooks/useFocusTrap'
import { useMediaQuery } from '@/shared/hooks/useMediaQuery'
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, SparkleIcon } from '@/shared/components/icons'
import { formatMoney } from '@/shared/lib/formatDisplayNumber'
import { nameParts } from '@/shared/tnved/codes'
import { GoodsCalculationResult, GoodsItemInput } from '@/shared/types/goods'
import { AntiDumpingChooser, AntiDumpingInfo } from './AntiDumpingChooser'
import { RowProblem } from '../../lib/errorGroups'
import { PRICE_CHECK_NOTE } from '../../lib/priceCheck'
import { displayNumber, dutyRateText, fixedNumber, itemNames, rowPaymentKzt, sirTitle, vatRateText } from '../../lib/resultValues'

// Вес — один знак после запятой: «20 230,0 кг».
const weight = (value?: string) => { const shown = fixedNumber(value, 1); return shown === '—' ? shown : `${shown} кг` }

type Props = {
  item: GoodsCalculationResult['items'][number]
  source?: GoodsItemInput
  index: number
  // Проблемы строки без дублей — каждая показывается у своего поля.
  problems: RowProblem[]
  antiDumpingInfo?: AntiDumpingInfo
  // «Строка 3 из 30»: место в показанном списке.
  position: number
  count: number
  onPrev?: () => void
  onNext?: () => void
  onClose: () => void
  // Поле цены — то же, что в таблице (общая логика правки).
  priceField: ReactNode
  aiNote?: string
  // «Вернуть прежнюю цену» у товара, исправленного проверкой ИИ (нет — подбор сейчас невозможен, кнопки нет).
  onRejectCheck?: () => void
  edited: boolean
  sirMode: boolean
  // По ИТС в блоке цены — поле ИТС строки, USD за 1 кг.
  itsMode: boolean
  loading: boolean
  onChangeCode: () => void
  // Открыть чат подбора кода ИИ для строки (нет — кнопки нет).
  onAgent?: () => void
  onToggleIncluded: (included: boolean) => void
  onAntiDumpingChoice: (key: string) => void
}

// Панель выбранной строки справа (на узком экране — выезжающая): код и ставки, цена с пояснением ИИ,
// количество и вес, расчёт по строке, включение строки в расчёт.
export function RowPanel({ item, source, index, problems, antiDumpingInfo, position, count, onPrev, onNext, onClose, priceField, aiNote, onRejectCheck, edited, sirMode, itsMode, loading, onChangeCode, onAgent, onToggleIncluded, onAntiDumpingChoice }: Props) {
  const names = itemNames(item, source)
  const code = item.code || source?.code || ''
  const snapshot = item.directorySnapshot
  // Описание позиции из номенклатуры: сервер кладёт его в name снимка, если товар из справочника не выбран
  // (иначе там название товара). tariffText — текст ставки («5%»), не описание.
  const productChosen = Boolean(source?.productDirectoryId) || snapshot?.productDirectoryId != null
  const nomenclatureName = !productChosen && typeof snapshot?.name === 'string' ? nameParts(snapshot.name).join(' ') : ''
  const description = nomenclatureName && nomenclatureName !== names.main && nomenclatureName !== names.sub ? nomenclatureName : ''
  const duty = dutyRateText(snapshot).replace(/^ЕТТ /, '')
  const vat = vatRateText(snapshot)
  const codeProblem = problems.find((problem) => problem.kind === 'code')
  const priceProblem = problems.some((problem) => problem.kind === 'price')
  const otherProblems = problems.filter((problem) => problem.kind === 'other')
  const currency = item.goodsCostCurrency || item.costCurrency || 'USD'
  const positive = (value?: string) => Number(String(value ?? '').replace(/\s/g, '')) > 0
  // Строка с ошибкой не рассчитана: вместо нулей — «—»; сбор распределяется и без расчёта строки.
  const known = (value: string) => item.errors?.length ? '' : value
  const lines: { label: string; value: string; title?: string }[] = [
    { label: 'Стоимость', value: formatMoney(priceProblem ? '' : item.goodsCost || item.costInput, currency) },
    ...(positive(item.deliveryUsd) ? [{ label: 'Доставка', value: formatMoney(item.deliveryUsd, 'USD') }] : []),
    { label: 'Таможенная стоимость', value: formatMoney(known(item.customsValueKzt), 'KZT'), title: item.sir ? sirTitle(item.sir) : undefined },
    { label: `Пошлина${duty ? ` ${duty}` : ''}`, value: formatMoney(known(item.dutyKzt), 'KZT') },
    ...(positive(item.antiDumpingKzt) ? [{ label: 'Антидемпинг', value: formatMoney(item.antiDumpingKzt, 'KZT') }] : []),
    { label: `НДС${vat ? ` ${vat}` : ''}`, value: formatMoney(known(item.vatKzt), 'KZT') },
    { label: 'Сбор', value: formatMoney(item.feeKzt, 'KZT'), title: 'Таможенный сбор, распределённый на строку' },
  ]

  // Уже 1440 px панель выезжает поверх таблицы (ResultStep.css): тогда это окно — Esc, фокус внутри, aria-modal.
  // Шире — колонка рядом с таблицей: фокус не заперт, Esc не перехватывается.
  const overlay = useMediaQuery('(max-width: 1439px)')
  const ref = useRef<HTMLElement>(null)
  useEscape(onClose, overlay)
  useFocusTrap(ref, overlay)

  return <aside className="rp card" ref={ref} tabIndex={-1} role={overlay ? 'dialog' : undefined} aria-modal={overlay || undefined} aria-label={`Строка ${index + 1}`}>
    {/* Наименование — одной строкой с многоточием: целиком оно в ячейке «Товар» и в подсказке. */}
    <div className="rp-head">
      <div className="rp-head-text">
        <span>Строка {position} из {count}</span>
        <h2 title={names.sub ? `${names.main} / ${names.sub}` : names.main}>{names.main}</h2>
      </div>
      <button type="button" className="icon-button ghost" onClick={onPrev} disabled={!onPrev} data-tip="Предыдущая строка (↑)" aria-label="Предыдущая строка"><ChevronUpIcon /></button>
      <button type="button" className="icon-button ghost" onClick={onNext} disabled={!onNext} data-tip="Следующая строка (↓)" aria-label="Следующая строка"><ChevronDownIcon /></button>
      <button type="button" className="icon-button ghost" onClick={onClose} data-tip="Закрыть панель" aria-label="Закрыть панель строки"><CloseIcon /></button>
    </div>

    <section className="rp-block">
      <div className="rp-block-head">
        <h3>Код ТН ВЭД</h3>
        {code && <span className="rp-head-actions">
          {onAgent && <button type="button" className="secondary sm rp-agent" onClick={onAgent} disabled={loading} title="Чат подбора кода ТН ВЭД с ИИ по этой строке"><SparkleIcon size={14} className="rp-sparkle" />Подбор кода ИИ</button>}
          <button type="button" className="button-link" onClick={onChangeCode} disabled={loading}>Сменить</button>
        </span>}
      </div>
      {code ? <CopyCode code={code} className="rp-code" /> : <p className="rp-field-error">Код не указан</p>}
      {code && codeProblem && <p className="rp-field-error">{codeProblem.text}</p>}
      {!code && <div className="rp-set">
        <button type="button" className="secondary" onClick={onChangeCode} disabled={loading}>Указать код</button>
        {onAgent && <button type="button" className="secondary rp-agent" onClick={onAgent} disabled={loading} title="Подобрать код ТН ВЭД с ИИ: чат по строке с фото и наименованиями"><SparkleIcon className="rp-sparkle" />Подобрать ИИ</button>}
      </div>}
      {description && <p className="rp-muted">{description}</p>}
      {(duty || vat) && <p className="rp-chips">{duty && <span className="chip">Пошлина {duty}</span>}{vat && <span className="chip">НДС {vat}</span>}</p>}
      {antiDumpingInfo && <div className="rp-dump">
        <span>Антидемпинг</span>
        <AntiDumpingChooser info={antiDumpingInfo} choice={source?.antiDumpingChoice} disabled={loading || item.excluded} onChoose={onAntiDumpingChoice} />
      </div>}
    </section>

    <section className="rp-block">
      <div className="rp-block-head"><h3>{itsMode ? 'ИТС, USD за 1 кг' : 'Цена за шт.'}</h3>{aiNote && <span className="badge warn">оценка ИИ</span>}</div>
      {priceField}
      {priceProblem && <p className="rp-field-todo">Укажите цену</p>}
      {aiNote && <p className="rp-muted">{aiNote}</p>}
      {onRejectCheck && aiNote?.startsWith(PRICE_CHECK_NOTE) && <button type="button" className="button-link" onClick={onRejectCheck} disabled={loading} title="Отменить правку ИИ для этого товара: цены подберутся заново, проверка ИИ этот товар больше не исправляет">Вернуть прежнюю цену</button>}
      {edited && <p className="rp-muted">В Excel: {formatMoney(source?.sourcePricePerPair, 'USD')}</p>}
      {sirMode && <p className="rp-muted">{item.sir ? `ТС по СУР: ${fixedNumber(item.sir.pricePerKgUsd, 2)} USD/кг × ${fixedNumber(item.sir.weightKg, 1)} кг. Цена инвойса на ТС не влияет` : item.sirIndicator ? `Индикатор СУР ${fixedNumber(item.sirIndicator.pricePerKgUsd, 2)} USD/кг есть, но ТС по нему не посчитана (нет веса или ТС задана вручную)` : 'Для кода нет индикатора СУР — строка считается по инвойсу'}</p>}
    </section>

    <div className="rp-block">
      <dl className="rp-grid">
        <div><dt>Мест</dt><dd>{displayNumber(item.places)}</dd></div>
        <div><dt>Количество</dt><dd>{displayNumber(item.pairs)} шт{item.pairsPerPlace && <small> · {displayNumber(item.pairsPerPlace)} в месте</small>}</dd></div>
        <div><dt>Брутто</dt><dd>{weight(item.grossKg)}</dd></div>
        <div><dt>Нетто</dt><dd>{weight(item.netKg)}</dd></div>
      </dl>
      {/* Прочие замечания (количество, вес, доставка) — рядом с количеством и весом. */}
      {otherProblems.map((problem) => <p key={problem.text} className={problem.tone === 'error' ? 'rp-field-error' : 'rp-field-todo'}>{problem.text}</p>)}
    </div>

    <section className="rp-block rp-calc">
      <h3>Расчёт по строке</h3>
      <dl>
        {lines.map((line) => <div key={line.label} title={line.title}><dt>{line.label}</dt><dd>{line.value}</dd></div>)}
      </dl>
    </section>

    {/* Итог и включение строки — внизу панели, видны всегда. */}
    <div className="rp-foot">
      <dl className="rp-total"><dt>К оплате</dt><dd>{formatMoney(rowPaymentKzt(item), 'KZT')}</dd></dl>
      <label className="rp-include">
        <input type="checkbox" checked={!item.excluded} disabled={loading} onChange={(event) => onToggleIncluded(event.target.checked)} />
        Учитывать строку в расчёте
      </label>
    </div>
  </aside>
}
