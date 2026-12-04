import { MouseEvent, ReactNode, RefObject } from 'react'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { CopyColumn } from '@/shared/components/CopyCode/CopyColumn'
import { CheckIcon, StateErrorIcon, StateOffIcon, StateTodoIcon, StateWarnIcon } from '@/shared/components/icons'
import { excelColumn, excelColumnHtml } from '@/shared/lib/excelColumn'
import { moneyText } from '@/shared/lib/rounding'
import { GoodsCalculationResult, GoodsItemInput, SirParams } from '@/shared/types/goods'
import { AiDot } from '../BudgetTool/BudgetTool'
import { AntiDumpingChooser, AntiDumpingInfo, antiDumpingTone } from './AntiDumpingChooser'
import { ProblemTone, RowProblem } from '../../lib/errorGroups'
import { wtoActive } from '../../lib/customsMode'
import { displayNumber, dutyRateText, fixedNumber, hasAntiDumping, itemDisplayName, parseCalculatorNumber, RowState, rowPaymentKzt, rowTotals, sirTitle, textColumn } from '../../lib/resultValues'

type ResultItem = GoodsCalculationResult['items'][number]

// Строка таблицы результата: состояние, проблемы, антидемпинг, названия, код и оценка цены ИИ.
export type ResultRow = { item: ResultItem; index: number; state: RowState; problems: RowProblem[]; antiDumpingInfo?: AntiDumpingInfo; names: { main: string; sub: string }; code: string; aiNote?: string; attention: boolean }

// Значок у номера: ошибка, предупреждение, следующий шаг (нет цены), исключена.
type Mark = 'bad' | 'warn' | 'todo' | 'off'
const MARK_LABEL: Record<Mark, string> = { bad: 'Ошибка', warn: 'Проверить', todo: 'Не указана цена', off: 'Исключена' }
const MARK: Record<ProblemTone, Mark> = { error: 'bad', warn: 'warn', todo: 'todo' }
// Тоны проблем от самого серьёзного.
const TONES: ProblemTone[] = ['error', 'warn', 'todo']

// Значок состояния строки (12 в круге 16px): форма отличается, а не только цвет (!, ?, –).
const STATE_ICON = { ok: CheckIcon, bad: StateErrorIcon, warn: StateWarnIcon, off: StateOffIcon, todo: StateTodoIcon }
export function StateIcon({ state }: { state: RowState | Mark }) {
  const Icon = STATE_ICON[state]
  return <Icon size={12} />
}

type Props = {
  result: GoodsCalculationResult
  items: GoodsItemInput[]
  // Все строки (для копирования колонок) и показанные фильтром.
  rows: ResultRow[]
  visible: ResultRow[]
  // Проблемы большинства строк — они в баннере, у строк не повторяются.
  common: Set<string>
  allColumns: boolean
  sir: SirParams
  delivery: boolean
  notCalculated: boolean
  // Включён фильтр или поиск: в «Итого» — пометка «по всем строкам», пустой список — с текстом emptyText.
  filtered: boolean
  emptyText: string
  onShowAll: () => void
  selected: number | null
  flashRow: number | null
  loading: boolean
  onRowClick: (event: MouseEvent<HTMLTableRowElement>, index: number) => void
  priceOf: (index: number) => string
  priceInput: (index: number, inTable: boolean, label: string) => ReactNode
  onAntiDumpingChoice: (index: number, key: string) => void
  wrapRef: RefObject<HTMLDivElement | null>
  tableRef: RefObject<HTMLTableElement | null>
}

// Таблица строк результата: шапка с копированием колонок в Excel, строки и «Итого».
export function ResultTable({ result, items, rows, visible, common, allColumns, sir, delivery, notCalculated, filtered, emptyText, onShowAll, selected, flashRow, loading, onRowClick, priceOf, priceInput, onAntiDumpingChoice, wrapRef, tableRef }: Props) {
  const checkTotals = rowTotals(result)
  const antiDumping = hasAntiDumping(result)
  const sirMode = sir.customsValueMode === 'sir'
  // По ИТС колонка цены — ИТС строки, USD за 1 кг (то же поле: priceInput / priceOf).
  const itsMode = sir.customsValueMode === 'its'
  const includedRows = result.items.filter((item) => !item.excluded)
  const sirGross = sir.sirWeight === 'gross'
  const sirDiscount = Number(sir.sirDiscountPercent || 0)
  const sirValueUsd = includedRows.reduce((total, item) => total + (parseCalculatorNumber(item.sir ? item.sir.valueUsd : item.costUsd) ?? 0), 0)
  // Пошлина по ВТО: тот же расчёт по ЕТТ (строки в том же порядке) — колонка «К оплате по ЕТТ» в любом виде. Старый сервер его не присылает.
  const noWto = result.withoutWto
  const noWtoPay = (index: number) => { const other = noWto?.items[index]; return other ? rowPaymentKzt(other) : '' }
  // Пошлина по ВТО: колонка «Пошлина, %» в любом виде — у строки со ставкой РК «ЕТТ → ВТО» («10% → 5%»), у остальных — ставка ЕТТ.
  const wtoMode = wtoActive(sir)
  const rateText = (snapshot?: Record<string, unknown>) => dutyRateText(snapshot).replace(/^ЕТТ /, '')
  const dutyRate = (item: ResultItem, index: number) => {
    if (!item.wtoRate) return rateText(item.directorySnapshot)
    const before = rateText(noWto?.items[index]?.directorySnapshot)
    const after = rateText(item.directorySnapshot) || item.wtoRate
    return before ? `${before} → ${after}` : after
  }
  // Копируются все строки, даже при фильтре: иначе в Excel значения съедут.
  const copyCol = (label: string, get: (item: GoodsCalculationResult['items'][number], index: number) => string | undefined) =>
    <CopyColumn label={label} text={() => excelColumn(result.items.map(get))} html={() => excelColumnHtml(result.items.map(get))} />
  const copyNames = <CopyColumn label="Товар" text={() => textColumn(result.items.map((item, index) => itemDisplayName(item, items[index])))} />
  // Код — только цифры, как у CopyCode.
  const copyCodes = <CopyColumn label="Код ТН ВЭД" text={() => textColumn(rows.map((row) => row.code.replace(/\D/g, '')))} />
  // «Все колонки»: ширины колонок, px (CSS), таблица не уже их суммы — «Товар» не уже 160 px и забирает остальное место.
  const wideMinWidth = 36 + 22 + 160 + 152 + 88 + 96 + 96 + 120 + (sirMode && sirDiscount > 0 ? 96 + 16 : 0 /* второй СУР 96 + «СУР −60%» шире на 16 */) + (delivery ? 120 : 0) + 120 + 112 + (antiDumping ? 136 : 0) + 112 + 96 + 136 + (wtoMode ? 120 : 0) + (noWto ? 136 : 0)
  // Итог колонки: значения нет ни у одной строки — «—», а не 0,00. calculatedOnly — суммы, которых нет у строк с ошибкой.
  const colTotal = (get: (item: GoodsCalculationResult['items'][number]) => string | undefined, total: string, calculatedOnly = false) =>
    includedRows.some((item) => !(calculatedOnly && item.errors?.length) && String(get(item) ?? '').trim() !== '') ? total : '—'
  // Стоимость, USD — и в обычном виде (8 колонок), остальные — только во «Всех колонках».
  const columns = 8 + (wtoMode ? 1 : 0) + (noWto ? 1 : 0) + (allColumns ? 1 + (sirMode && sirDiscount > 0 ? 1 : 0) + (delivery ? 1 : 0) + 4 + (antiDumping ? 1 : 0) : 0)

  return <div className={allColumns ? 'rs-table-wrap wide' : 'rs-table-wrap'} ref={wrapRef}>
    <table className="rs-table" ref={tableRef} style={allColumns ? { ['--rs-min' as string]: `${wideMinWidth}px` } : undefined}>
      <caption className="rs-sr">Строки расчёта: нажмите на строку, чтобы открыть подробности; ↑ ↓ — соседняя строка. Цену можно менять в таблице: Enter — следующая строка, Esc — вернуть цену</caption>
      <thead>
        <tr>
          <th className="rs-num" scope="col">№</th>
          <th className="rs-mark" scope="col"><span className="rs-sr">Состояние строки</span></th>
          <th className="rs-name" scope="col"><span className="rs-head">{copyNames}<span>Товар</span></span></th>
          <th className="rs-code" scope="col"><span className="rs-head">{copyCodes}<span>Код ТН ВЭД</span></span></th>
          <th className="rs-qty" scope="col"><span className="rs-head">{copyCol('Кол-во', (item) => item.pairs)}<span>Кол-во</span></span></th>
          {allColumns && (sirMode ? <>
            <th className="rs-w" scope="col" title={sirGross ? 'Вес брутто — по нему считается ТС' : 'Вес нетто — по нему считается ТС'}><span className="rs-head">{copyCol(sirGross ? 'Брутто' : 'Нетто', (item) => sirGross ? item.grossKg : item.netKg)}<span>{sirGross ? 'Брутто' : 'Нетто'}, кг</span></span></th>
          </> : <th className="rs-w" scope="col"><span className="rs-head">{copyCol('Нетто', (item) => item.netKg)}<span>Нетто, кг</span></span></th>)}
          {/* Главная колонка СУР — цена со снижением, по ней считается ТС; исходный индикатор — только во «Всех колонках». */}
          {allColumns && sirMode && sirDiscount > 0 && <th scope="col" className="rs-sir-col" title="Стоимостной индикатор риска из файла профиля, USD за 1 кг"><span className="rs-head">{copyCol('СУР', (item) => (item.sir ?? item.sirIndicator)?.priceUsd)}<span>СУР, USD/&#8288;кг</span></span></th>}
          {sirMode
            ? <th scope="col" className={sirDiscount > 0 ? "rs-sir-col rs-sir-off" : "rs-sir-col"} title={sirDiscount > 0 ? `Индикатор со снижением: берётся ${100 - sirDiscount} %` : 'Стоимостной индикатор риска из файла профиля, USD за 1 кг'}><span className="rs-head">{copyCol(sirDiscount > 0 ? 'СУР со снижением' : 'СУР', (item) => (item.sir ?? item.sirIndicator)?.pricePerKgUsd)}<span>{sirDiscount > 0 ? `СУР −${displayNumber(sir.sirDiscountPercent)}%` : 'СУР'}, USD/&#8288;кг</span></span></th>
            : itsMode
              ? <th scope="col" className="rs-price-col rs-its-col" title="ИТС строки, USD за 1 кг: стоимость = ИТС × нетто. Меняется прямо в таблице"><span className="rs-head">{copyCol('ИТС', (_item, index) => priceOf(index))}<span>ИТС, USD/&#8288;кг</span></span></th>
              : <th scope="col" className="rs-price-col" title="Цену единицы можно менять прямо в таблице"><span className="rs-head">{copyCol('Цена ед.', (_item, index) => priceOf(index))}<span>Цена, USD</span></span></th>}
          {sirMode
            ? <th className="rs-usd" scope="col" title="Вес × СУР со снижением; у строк без индикатора — стоимость по инвойсу"><span className="rs-head">{copyCol('ТС, USD', (item) => item.sir ? item.sir.valueUsd : item.goodsCost || item.costInput)}<span>ТС, USD</span></span></th>
            : <th className="rs-usd" scope="col"><span className="rs-head">{copyCol('Стоимость', (item) => item.goodsCost || item.costInput)}<span>Стоимость, USD</span></span></th>}
          {allColumns && <>
            {delivery && <th className="rs-usd" scope="col"><span className="rs-head">{copyCol('Доставка', (item) => item.deliveryUsd)}<span>Доставка, USD</span></span></th>}
            <th className="rs-cv" scope="col" title="Таможенная стоимость"><span className="rs-head">{copyCol('ТС, KZT', (item) => item.customsValueKzt)}<span>ТС, KZT</span></span></th>
            <th className="rs-tax" scope="col"><span className="rs-head">{copyCol('Пошлина', (item) => item.dutyKzt)}<span>Пошлина, KZT</span></span></th>
            {antiDumping && <th className="rs-tax rs-ad" scope="col"><span className="rs-head">{copyCol('Антидемпинг', (item) => item.antiDumpingKzt)}<span>Антидемпинг, KZT</span></span></th>}
            <th className="rs-tax" scope="col"><span className="rs-head">{copyCol('НДС', (item) => item.vatKzt)}<span>НДС, KZT</span></span></th>
            <th className="rs-fee" scope="col" title="Таможенный сбор"><span className="rs-head">{copyCol('Сбор', (item) => item.feeKzt)}<span>Сбор, KZT</span></span></th>
          </>}
          {wtoMode && <th className="rs-duty-rate" scope="col" title="Ставка пошлины: у строки со ставкой РК по ВТО — ЕТТ → ВТО"><span className="rs-head">{copyCol('Пошлина, %', (item, index) => dutyRate(item, index))}<span>Пошлина, %</span></span></th>}
          {noWto && <th className="rs-pay-nowto" scope="col" title="К оплате по ставкам ЕТТ, без ставок РК по ВТО"><span className="rs-head">{copyCol('К оплате по ЕТТ', (_item, index) => noWtoPay(index))}<span>К оплате по ЕТТ, KZT</span></span></th>}
          <th className="rs-pay" scope="col" title="Пошлина + антидемпинг + НДС + сбор"><span className="rs-head">{copyCol('К оплате', (item) => rowPaymentKzt(item))}<span>К оплате, KZT</span></span></th>
        </tr>
      </thead>
      <tbody>
        {visible.length === 0 && <tr className="rs-empty"><td className="dir-empty" colSpan={columns}>
          {emptyText} <button type="button" className="button-link" onClick={onShowAll}>Показать все строки</button>
        </td></tr>}
        {visible.map(({ item, index, state, problems, antiDumpingInfo, names, code, aiNote }) => {
          const source = items[index]
          // Значок и текст — только у проблем, которых нет у большинства строк (общие — в баннере). Самая серьёзная — первой:
          // подпись под товаром совпадает со значком (нет кода важнее, чем нет цены).
          const reason = problems.filter((problem) => !common.has(problem.text)).sort((a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone))
          // Антидемпинг не выбран — тоже «Проверить»: строка считается во «Внимании», выбор — в панели строки или в колонке «Пошлина».
          const adAsk = !item.excluded && antiDumpingTone(antiDumpingInfo) === 'ask'
          const tone = TONES.find((value) => reason.some((problem) => problem.tone === value)) ?? (adAsk ? 'warn' : undefined)
          const mark: Mark | null = item.excluded ? 'off' : tone ? MARK[tone] : null
          const adHint = adAsk ? `${antiDumpingInfo?.text || 'Антидемпинг: выберите вариант ставки'}. Нажмите строку — выбор в панели строки.` : ''
          const markTitle = [...(item.excluded ? [] : reason).map((problem) => problem.text), adHint].filter(Boolean).join('\n')
          const currency = item.goodsCostCurrency || item.costCurrency || 'USD'
          // Индикатор есть и у строки без веса (sirIndicator): ТС тогда по инвойсу, но число индикатора показываем.
          const indicator = item.sir ?? item.sirIndicator
          const rowClass = [
            `rs-row-${state}`,
            item.excluded ? 'rv-excluded' : '',
            selected === index ? 'selected' : '',
            flashRow === index ? 'flash' : '',
            wtoMode && item.wtoRate ? 'rs-wto-row' : '',
          ].filter(Boolean).join(' ')

          return (
            <tr key={index} id={`rs-row-${index}`} className={rowClass} onClick={(event) => onRowClick(event, index)} aria-current={selected === index ? 'true' : undefined}>
              <td className="rs-num">{index + 1}</td>
              <td className="rs-mark">{mark && <span className={`rs-state ${mark}`} role="img" aria-label={MARK_LABEL[mark]} title={markTitle || MARK_LABEL[mark]}><StateIcon state={mark} /></span>}</td>
              <td className="rs-name">
                {/* Одна строка, как на этапе проверки: русское название и серым — китайское. «Все колонки» — только русское, полное — в подсказке. */}
                <span className="rs-name-main" title={names.sub ? `${names.main} / ${names.sub}` : names.main}>{names.main}{names.sub && !allColumns && <span className="rs-name-sub"> · {names.sub}</span>}</span>
                {/* Выбор антидемпинга прямо в строке, пока колонка «Пошлина» (где он тоже есть) скрыта. Щелчок по кнопке не открывает панель строки. */}
                {(reason.length > 0 || (antiDumpingInfo && !allColumns)) && <span className="rs-reason-row">
                  {antiDumpingInfo && !allColumns && <span className="rs-reason-ad" onClick={(event) => event.stopPropagation()}>
                    <AntiDumpingChooser info={antiDumpingInfo} choice={source?.antiDumpingChoice} disabled={loading || item.excluded} onChoose={(key) => onAntiDumpingChoice(index, key)} />
                  </span>}
                  {reason.length > 0 && <span className={`rs-reason ${reason[0].tone}`} title={reason.map((problem) => problem.text).join('\n')}>{reason[0].text}{reason.length > 1 && ` и ещё ${reason.length - 1}`}</span>}
                </span>}
              </td>
              <td className="rs-code">{code ? <CopyCode code={code} /> : '—'}</td>
              <td>{displayNumber(item.pairs)}</td>
              {allColumns && <td>{fixedNumber(sirMode && sirGross ? item.grossKg : item.netKg, 1)}</td>}
              {allColumns && sirMode && sirDiscount > 0 && <td className="rs-sir-col">{indicator ? fixedNumber(indicator.priceUsd, 2) : '—'}</td>}
              {sirMode
                ? <td className="rs-sir-col" title={item.sir ? `Профиль риска ${item.sir.profile}, страна ${item.sir.country}` : indicator ? `Профиль риска ${indicator.profile}, страна ${indicator.country}. ТС по индикатору не посчитана (нет веса или ТС задана вручную) — см. ошибки строки` : 'Для кода индикатора нет — строка считается по инвойсу'}>{indicator ? fixedNumber(indicator.pricePerKgUsd, 2) : <span className="rs-sir-none">нет</span>}</td>
                : <td className={itsMode ? 'rs-price-col rs-its-col' : 'rs-price-col'}><span className="price-field">{!itsMode && <AiDot note={aiNote} />}{priceInput(index, true, `${itsMode ? 'ИТС, USD за 1 кг' : 'Цена за единицу, USD'}, строка ${index + 1}: ${names.main}`)}</span></td>}
              {sirMode
                ? <td>{item.sir ? displayNumber(item.sir.valueUsd) : <>{displayNumber(item.goodsCost || item.costInput)}{currency !== 'USD' && <small> {currency}</small>}</>}</td>
                : <td>{displayNumber(item.goodsCost || item.costInput)}{currency !== 'USD' && <small> {currency}</small>}</td>}
              {allColumns && <>
                {delivery && <td>{displayNumber(item.deliveryUsd)}</td>}
                <td title={item.sir ? sirTitle(item.sir) : undefined}>{displayNumber(item.customsValueKzt)}</td>
                <td onClick={(event) => event.stopPropagation()}>{displayNumber(item.dutyKzt)}{antiDumpingInfo && <AntiDumpingChooser info={antiDumpingInfo} choice={source?.antiDumpingChoice} disabled={loading || item.excluded} onChoose={(key) => onAntiDumpingChoice(index, key)} />}</td>
                {antiDumping && <td title={antiDumpingInfo?.text}>{displayNumber(item.antiDumpingKzt)}</td>}
                <td>{displayNumber(item.vatKzt)}</td>
                <td>{displayNumber(item.feeKzt)}</td>
              </>}
              {wtoMode && <td className="rs-duty-rate">{dutyRate(item, index) || '—'}</td>}
              {noWto && <td>{displayNumber(noWtoPay(index))}</td>}
              <td className="rs-pay">{displayNumber(rowPaymentKzt(item))}</td>
            </tr>
          )
        })}
      </tbody>
      <tfoot>
        <tr>
          <td className="rs-num" />
          <td className="rs-mark" />
          <td className="rs-name">Итого{filtered && <small> · по всем строкам</small>}</td>
          <td className="rs-code" />
          <td>{displayNumber(checkTotals.quantity)}</td>
          {allColumns && <td>{colTotal((item) => sirMode && sirGross ? item.grossKg : item.netKg, fixedNumber(sirMode && sirGross ? checkTotals.grossKg : checkTotals.netKg, 1))}</td>}
          <td className={sirMode ? 'rs-sir-col' : itsMode ? 'rs-price-col rs-its-col' : 'rs-price-col'} />
          {allColumns && sirMode && sirDiscount > 0 && <td className="rs-sir-col" />}
          <td>{sirMode ? colTotal((item) => item.sir ? item.sir.valueUsd : item.goodsCost || item.costInput, displayNumber(moneyText(sirValueUsd))) : colTotal((item) => item.goodsCost || item.costInput, displayNumber(result.totals.totalCostUsd))}</td>
          {allColumns && <>
            {delivery && <td>{colTotal((item) => item.deliveryUsd, displayNumber(result.totals.totalDeliveryUsd))}</td>}
            <td>{colTotal((item) => item.customsValueKzt, displayNumber(result.totals.customsValueKzt), true)}</td>
            <td>{colTotal((item) => item.dutyKzt, displayNumber(result.totals.dutyKzt), true)}</td>
            {antiDumping && <td>{colTotal((item) => item.antiDumpingKzt, displayNumber(result.totals.antiDumpingKzt), true)}</td>}
            <td>{colTotal((item) => item.vatKzt, displayNumber(result.totals.vatKzt), true)}</td>
            <td>{colTotal((item) => item.feeKzt, displayNumber(result.totals.feeKzt))}</td>
          </>}
          {wtoMode && <td className="rs-duty-rate" />}
          {noWto && <td>{notCalculated ? '—' : displayNumber(noWto.totals.customsPaymentsKzt)}</td>}
          <td className="rs-pay">{notCalculated ? '—' : displayNumber(result.totals.customsPaymentsKzt)}</td>
        </tr>
      </tfoot>
    </table>
  </div>
}
