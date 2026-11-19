import { ReactNode, useEffect, useState } from 'react'
import { SirParams, SirWeight } from '@/shared/types/goods'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import './SirControls.css'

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
  disabled: boolean
  onChange: (patch: SirParams) => void
  // Справа в той же строке (по инвойсу — бюджет и «Подобрать цены»).
  children?: ReactNode
}

// Полоса под итогом: «Таможенная стоимость [По инвойсу | По ИТП | По ИТС | По СУР]». По ИТП — справа ИТП, USD/кг: стоимость строки =
// нетто × ИТП, цена из файла не учитывается; ТС считается от неё, доставка сверху. По ИТС — то же, но ИТС у каждой строки свой и вводится
// в таблице вместо цены, справа полей нет. По СУР — справа вес, снижение, страна и сколько строк
// по СУР: ТС = вес нетто или брутто × индикатор КГД × (1 − снижение %); строки без индикатора — по инвойсу.
export function SirControls({ sir, sirRows, totalRows, disabled, onChange, children }: Props) {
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

  function applyCountry() {
    const value = countryText.trim().toUpperCase()
    if (!countryOk) { setCountryText(country); return }
    if (value !== country) onChange({ sirCountry: value })
  }

  function applyItp() {
    if (!itpOk) { setItpText(itp.replace('.', ',')); return }
    if (Number(itpValue || 0) !== Number(itp || 0)) onChange({ itpUsdPerKg: itpValue })
  }

  // Не по инвойсу — полоса своего цвета (ResultSummary.css): СУР зелёная, ИТП синяя, ИТС фиолетовая.
  return <div className={mode === 'invoice' ? 'sir-bar' : `sir-bar on ${mode}`} role="group" aria-label="Таможенная стоимость">
    {/* Всегда коротко «ТС»: подпись одной ширины во всех режимах — кнопки не сдвигаются. Полное название — в title и aria-label группы. */}
    <span className="sir-label" title="Таможенная стоимость" aria-hidden="true">ТС</span>
    <Segmented role="radiogroup" label="Как считать таможенную стоимость" value={mode} onChange={(value) => onChange({ customsValueMode: value })} options={[
      { value: 'invoice', label: 'По инвойсу', disabled, title: 'Таможенная стоимость = стоимость по инвойсу + доставка' },
      { value: 'itp', label: 'По ИТП', disabled, title: 'Стоимость строки = нетто × ИТП (USD за 1 кг), цена из файла не учитывается. Таможенная стоимость = эта стоимость + доставка' },
      { value: 'its', label: 'По ИТС', disabled, title: 'Стоимость строки = ИТС строки (USD за 1 кг) × нетто, ИТС вводится в таблице вместо цены; цена из файла не учитывается. Таможенная стоимость = эта стоимость + доставка' },
      { value: 'sir', label: 'По СУР', disabled, title: 'Таможенная стоимость = вес × стоимостной индикатор риска КГД (USD за 1 кг) × (1 − снижение) + доставка' },
    ]} />
    {mode === 'itp' && <>
      <span className="sir-sep" aria-hidden="true" />
      <label className="sir-field" title="ИТП, USD за 1 кг нетто — один на всю смету: стоимость строки = нетто × ИТП. Enter — применить">
        ИТП
        <input className={itpOk ? 'sir-itp' : 'sir-itp invalid'} inputMode="decimal" value={itpText} placeholder="укажите" autoFocus={!itp} onChange={(event) => setItpText(event.target.value)} onBlur={applyItp}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyItp() } else if (event.key === 'Escape') setItpText(itp.replace('.', ',')) }}
          disabled={disabled} aria-label="ИТП, USD за 1 кг нетто" aria-invalid={!itpOk} />
        USD/кг
      </label>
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
