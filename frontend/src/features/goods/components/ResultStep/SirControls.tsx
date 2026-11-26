import { KeyboardEvent, ReactNode, useEffect, useState } from 'react'
import { ItpGapMode, SirParams, SirWeight } from '@/shared/types/goods'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { NumberField } from '@/shared/components/NumberField/NumberField'
import { Button } from '@/shared/components/Button/Button'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { decimalText } from '@/shared/lib/rounding'
import { parseGap } from '../../hooks/useBudgetDistribution'
import { wtoActive } from '../../lib/customsMode'
import { BUDGET_MAX_GAP, BUDGET_MIN_GAP } from '../../lib/distributeBudget'
import '../BudgetTool/BudgetTool.css'
import './SirControls.css'

const usd = (value: number) => formatRuNumber(decimalText(value, 2))
const ITP_GAP_HINT = `на заданную разницу меньше или больше кассы (по умолчанию меньше на ${BUDGET_MIN_GAP}–${BUDGET_MAX_GAP} USD)`

const QUICK_DISCOUNTS = ['0', '50', '60', '70']

// «−60» и «60 %» — одно и то же: снижение индикатора на 60 %, то есть 40 % от СУР.
const discountValue = (text: string) => text.replace(',', '.').replace(/[−-]/g, '').replace('%', '').trim()
const validDiscount = (text: string) => text === '' || (/^\d+(\.\d+)?$/.test(text) && Number(text) < 100)
const sameDiscount = (a: string, b: string) => Number(a || 0) === Number(b || 0)

// Вес и снижение СУР: в полосе сметы и в окне сравнения.
export function SirOptions({ weight, discount, disabled, onChange }: { weight: SirWeight; discount: string; disabled: boolean; onChange: (patch: SirParams) => void }) {
  // Своё снижение — в поле рядом с кнопками; пока выбрана кнопка, поле пустое.
  const custom = !QUICK_DISCOUNTS.some((value) => sameDiscount(value, discount))
  const [customText, setCustomText] = useState(custom ? discount : '')
  useEffect(() => setCustomText(custom ? discount : ''), [discount, custom])
  const typedDiscount = discountValue(customText)
  const discountOk = validDiscount(typedDiscount)
  const resetCustom = () => setCustomText(custom ? discount : '')

  function applyDiscount() {
    if (!discountOk || typedDiscount === '') { resetCustom(); return }
    if (!sameDiscount(typedDiscount, discount)) onChange({ sirDiscountPercent: typedDiscount })
  }

  return <>
    <Segmented<SirWeight> role="radiogroup" label="Вес для СУР" value={weight === 'gross' ? 'gross' : 'net'} onChange={(value) => onChange({ sirWeight: value })}
      options={[{ value: 'net', label: 'Нетто', disabled }, { value: 'gross', label: 'Брутто', disabled }]} />
    <span className="sir-sep" aria-hidden="true" />
    <span className="sir-field">Снижение</span>
    {/* Своё снижение (поле справа) — ни одна кнопка не выбрана; остановка Tab тогда на первой. */}
    <Segmented role="radiogroup" label="Снижение индикатора" value={QUICK_DISCOUNTS.find((value) => sameDiscount(value, discount)) ?? ''}
      onChange={(value) => onChange({ sirDiscountPercent: value === '0' ? '' : value })}
      options={QUICK_DISCOUNTS.map((value) => ({ value, label: value === '0' ? '0' : `−${value}`, disabled, title: value === '0' ? 'Индикатор без снижения' : `Берётся ${100 - Number(value)} % индикатора` }))} />
    <label className={['rs-joined', 'sir-custom', custom ? 'active' : '', discountOk ? '' : 'invalid'].filter(Boolean).join(' ')} title="Своё снижение, %: Enter — применить">
      <input inputMode="decimal" value={customText} onChange={(event) => setCustomText(event.target.value)} onBlur={applyDiscount}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyDiscount() } else if (event.key === 'Escape') resetCustom() }}
        placeholder="своё" disabled={disabled} aria-label="Своё снижение индикатора, %" aria-invalid={!discountOk} />
      <i>%</i>
    </label>
  </>
}

type Props = {
  sir: SirParams
  // Строки, посчитанные по СУР, и включённые строки сметы.
  sirRows: number
  totalRows: number
  // Σ нетто включённых строк, кг — для примера кассы по ИТП.
  netKg: number
  disabled: boolean
  onChange: (patch: SirParams) => void
  // «ИТС на все» (режим «по ИТС»): один ИТС всем строкам.
  onItsAll?: (value: string) => void
  // Справа в той же строке (по инвойсу — бюджет и «Подобрать цены»).
  children?: ReactNode
}

// Полоса под итогом: «Таможенная стоимость [По инвойсу | По ИТП | По ИТС | По СУР]». По ИТП — справа ИТП, USD/кг: касса = нетто × ИТП;
// стоимость строк подбирается по весу нетто так, чтобы растаможка к оплате была меньше или больше кассы на заданную разницу (справа «Итог»,
// как в подборе цен под кассу; по умолчанию меньше на 35–45 USD), цена из файла не учитывается; ТС считается от неё, доставка сверху. По ИТС — стоимость строки = ИТС строки × нетто, ИТС у каждой строки свой и вводится
// в таблице вместо цены; справа «ИТС на все» — один ИТС всем строкам (Enter или «Применить», не по уходу из поля). По СУР — справа вес, снижение, страна и сколько строк
// по СУР: ТС = вес нетто или брутто × индикатор КГД × (1 − снижение %); строки без индикатора — по инвойсу.
// По инвойсу — справа «Пошлина [Обычный | ВТО+ЕТТ]»: ВТО — пошлина по ставкам РК по ВТО (wto); с ИТП, ИТС и СУР не сочетается.
export function SirControls({ sir, sirRows, totalRows, netKg, disabled, onChange, onItsAll, children }: Props) {
  const mode = sir.customsValueMode === 'sir' || sir.customsValueMode === 'itp' || sir.customsValueMode === 'its' ? sir.customsValueMode : 'invoice'
  const country = sir.sirCountry || 'CN'
  const [countryText, setCountryText] = useState(country)
  useEffect(() => setCountryText(country), [country])
  const countryOk = /^([A-Za-z]{2}|00)$/.test(countryText.trim())
  const invoiceRows = totalRows - sirRows
  const itp = sir.itpUsdPerKg ?? ''
  const [itpText, setItpText] = useState(itp.replace('.', ','))
  useEffect(() => setItpText(itp.replace('.', ',')), [itp])
  const itpValue = itpText.trim().replace(',', '.')
  const itpOk = itpValue === '' || (/^\d+(\.\d+)?$/.test(itpValue) && Number(itpValue) > 0)
  // «ИТС на все»: поле не связано со строками, после применения очищается.
  const [itsText, setItsText] = useState('')
  const itsValue = itsText.trim().replace(',', '.')
  const itsOk = itsValue === '' || (/^\d+(\.\d+)?$/.test(itsValue) && Number(itsValue) > 0)

  // Разница с кассой по ИТП: не задана (и старый сервер) — меньше на 35–45. Неверный ввод помечается и в расчёт не уходит.
  const gapOver = sir.itpGapMode === 'over'
  const gapMin = sir.itpGapMin || String(BUDGET_MIN_GAP)
  const gapMax = sir.itpGapMax || String(BUDGET_MAX_GAP)
  const [gapMinText, setGapMinText] = useState(gapMin)
  const [gapMaxText, setGapMaxText] = useState(gapMax)
  useEffect(() => setGapMinText(gapMin), [gapMin])
  useEffect(() => setGapMaxText(gapMax), [gapMax])
  const gap = parseGap(gapMinText, gapMaxText)
  // Касса = Σ нетто × ИТП — справа от поля ИТП.
  const itpCash = itpOk && itpValue !== '' ? netKg * Number(itpValue) : null

  function applyCountry() {
    const value = countryText.trim().toUpperCase()
    if (!countryOk) { setCountryText(country); return }
    if (value !== country) onChange({ sirCountry: value })
  }

  function applyItp() {
    if (!itpOk) { setItpText(itp.replace('.', ',')); return }
    if (Number(itpValue || 0) !== Number(itp || 0)) onChange({ itpUsdPerKg: itpValue })
  }

  // Только Enter или кнопка: уход из поля не перезаписывает построчные ИТС.
  function applyItsAll() {
    if (!itsOk || itsValue === '' || !onItsAll) return
    onItsAll(itsValue)
    setItsText('')
  }

  function applyGap() {
    if (!gap) return
    if (gap.min !== Number(gapMin) || gap.max !== Number(gapMax)) onChange({ itpGapMin: gapMinText.trim(), itpGapMax: gapMaxText.trim() })
  }

  const gapKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') { event.preventDefault(); applyGap() } else if (event.key === 'Escape') { setGapMinText(gapMin); setGapMaxText(gapMax) }
  }

  // Не по инвойсу — полоса своего цвета (ResultSummary.css): СУР зелёная, ИТП синяя, ИТС фиолетовая; по инвойсу с ВТО — бирюзовая.
  const wto = wtoActive(sir)
  return <div className={wto ? 'sir-bar on wto' : mode === 'invoice' ? 'sir-bar' : `sir-bar on ${mode}`} role="group" aria-label="Таможенная стоимость">
    {/* Всегда коротко «ТС»: подпись одной ширины во всех режимах — кнопки не сдвигаются. Полное название — в title и aria-label группы. */}
    <span className="sir-label" title="Таможенная стоимость" aria-hidden="true">ТС</span>
    {/* Смена вкладки ВТО не снимает: выбор «ВТО+ЕТТ» действует только по инвойсу (wtoActive) и возвращается вместе с ним. */}
    <Segmented role="radiogroup" label="Как считать таможенную стоимость" value={mode} onChange={(value) => onChange({ customsValueMode: value })} options={[
      { value: 'invoice', label: 'По инвойсу', disabled, title: 'Таможенная стоимость = стоимость по инвойсу + доставка' },
      { value: 'itp', label: 'По ИТП', disabled, title: `Касса = нетто × ИТП (USD за 1 кг); стоимость строк подбирается по весу нетто так, чтобы растаможка к оплате была ${ITP_GAP_HINT}, цена из файла не учитывается. Таможенная стоимость = эта стоимость + доставка` },
      { value: 'its', label: 'По ИТС', disabled, title: 'Стоимость строки = ИТС строки (USD за 1 кг) × нетто, ИТС вводится в таблице вместо цены; цена из файла не учитывается. Таможенная стоимость = эта стоимость + доставка' },
      { value: 'sir', label: 'По СУР', disabled, title: 'Таможенная стоимость = вес × стоимостной индикатор риска КГД (USD за 1 кг) × (1 − снижение) + доставка' },
    ]} />
    {mode === 'invoice' && <>
      <span className="sir-sep" aria-hidden="true" />
      <span className="sir-field">Пошлина</span>
      <Segmented role="radiogroup" label="Пошлина по ЕТТ или по ВТО" value={wto ? 'wto' : 'ett'} onChange={(value) => onChange({ wto: value === 'wto' })} options={[
        { value: 'ett', label: 'Обычный', disabled, title: 'Пошлина по Единому таможенному тарифу ЕАЭС' },
        { value: 'wto', label: 'ВТО + ЕТТ', disabled, title: 'Пошлина по ставкам РК по обязательствам ВТО (перечень, Решение Совета ЕЭК № 59); где ставки РК нет — по ЕТТ' },
      ]} />
    </>}
    {mode === 'itp' && <>
      <span className="sir-sep" aria-hidden="true" />
      <label className="sir-field" title={`ИТП, USD за 1 кг нетто — один на всю смету: касса = нетто × ИТП; стоимость строк подбирается по весу нетто так, чтобы растаможка к оплате была ${ITP_GAP_HINT}. Enter — применить`}>
        ИТП
        <input className={itpOk ? 'sir-itp' : 'sir-itp invalid'} inputMode="decimal" value={itpText} placeholder="укажите" autoFocus={!itp} onChange={(event) => setItpText(event.target.value)} onBlur={applyItp}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyItp() } else if (event.key === 'Escape') setItpText(itp.replace('.', ',')) }}
          disabled={disabled} aria-label="ИТП, USD за 1 кг нетто" aria-invalid={!itpOk} />
        USD/кг
      </label>
      {itpCash !== null && <>
        <span className="sir-sep" aria-hidden="true" />
        <span className="sir-field" title="Касса = Σ нетто × ИТП">Касса <b className="sir-cash">{usd(itpCash)}</b> USD</span>
      </>}
      <span className="sir-sep" aria-hidden="true" />
      <span className="sir-field">Итог</span>
      <Segmented<ItpGapMode> role="radiogroup" label="Итог меньше или больше кассы" value={gapOver ? 'over' : 'under'} onChange={(value) => onChange({ itpGapMode: value })}
        options={[{ value: 'under', label: 'Меньше', disabled }, { value: 'over', label: 'Больше', disabled }]} />
      <span className="budget-gap-range">
        <span>кассы на</span>
        <NumberField className={gap ? 'sir-itp' : 'sir-itp invalid'} value={gapMinText} onChange={setGapMinText} onBlur={applyGap} onKeyDown={gapKeys} disabled={disabled} aria-label="Разница с кассой от, USD" aria-invalid={!gap || undefined} />
        <span>–</span>
        <NumberField className={gap ? 'sir-itp' : 'sir-itp invalid'} value={gapMaxText} onChange={setGapMaxText} onBlur={applyGap} onKeyDown={gapKeys} disabled={disabled} aria-label="Разница с кассой до, USD" aria-invalid={!gap || undefined} />
        <span>USD</span>
      </span>
      {!gap && <span className="budget-gap-example invalid">Числа не меньше нуля, «от» не больше «до»</span>}
    </>}
    {mode === 'its' && onItsAll && <>
      <span className="sir-sep" aria-hidden="true" />
      <label className="sir-field" title="ИТС, USD за 1 кг нетто — ставится всем строкам сметы, построчные ИТС заменяются. Enter — применить, Esc — очистить">
        ИТС на все
        <input className={itsOk ? 'sir-itp' : 'sir-itp invalid'} inputMode="decimal" value={itsText} onChange={(event) => setItsText(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyItsAll() } else if (event.key === 'Escape') setItsText('') }}
          disabled={disabled} aria-label="ИТС на все строки, USD за 1 кг нетто" aria-invalid={!itsOk} />
        USD/кг
      </label>
      <Button variant="secondary" size="sm" onClick={applyItsAll} disabled={disabled}>Применить</Button>
    </>}
    {mode === 'sir' && <>
      <span className="sir-sep" aria-hidden="true" />
      <SirOptions weight={sir.sirWeight === 'gross' ? 'gross' : 'net'} discount={sir.sirDiscountPercent ?? ''} disabled={disabled} onChange={onChange} />
      <span className="sir-sep" aria-hidden="true" />
      {/* Страна выглядит текстом, поле — при наведении и вводе. */}
      <label className="sir-field" title="Колонка страны в файлах профилей риска; файлы «…_прил CN» — для Китая. Нажмите, чтобы изменить">
        Страна
        <input className={countryOk ? 'sir-country' : 'sir-country invalid'} value={countryText} maxLength={2} onChange={(event) => setCountryText(event.target.value.toUpperCase())} onBlur={applyCountry}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyCountry() } else if (event.key === 'Escape') setCountryText(country) }}
          disabled={disabled} aria-label="Страна для СУР, двухбуквенный код" aria-invalid={!countryOk} />
      </label>
      <span className="sir-count" role="status" title="Цены инвойса на таможенную стоимость не влияют; строки без индикатора — по инвойсу">по СУР <b>{sirRows}</b> из {totalRows}{invoiceRows > 0 && ` · ${invoiceRows} по инвойсу`}</span>
    </>}
    {children && <div className="sir-extra">{children}</div>}
  </div>
}
