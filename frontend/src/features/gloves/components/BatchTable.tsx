import { ReactNode, RefObject, useState } from 'react'
import { parseCalculatorNumber } from '@/features/goods/lib/resultValues'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { decimalText } from '@/shared/lib/rounding'
import { formatCode } from '@/shared/tnved/codes'

export type BatchTableRow = {
  photos: string[]
  model: string
  // Модели нет в справочнике — метка «новая».
  isNew?: boolean
  name: ReactNode
  // Янтарная строка под наименованием: подсказка ИИ, ошибка расчёта.
  note?: string
  code: string
  brand: string
  places: string
  pairs: string
  grossKg: string
  // До подбора цен — «—».
  price?: ReactNode
  cost?: string
  payment?: string
  // Строка не участвует в расчёте.
  excluded?: boolean
}

type Props = {
  rows: BatchTableRow[]
  onBrand: (index: number, value: string) => void
  totalCost?: string
  totalPayment?: string
  tableRef?: RefObject<HTMLTableElement | null>
}

const shown = (value?: string) => formatRuNumber(value) || '—'

// Строки партии: прокручиваются внутри карточки, шапка и «Итого» закреплены.
export function BatchTable({ rows, onBrand, totalCost, totalPayment, tableRef }: Props) {
  const included = rows.filter((row) => !row.excluded)
  const sum = (field: 'places' | 'pairs' | 'grossKg') => formatRuNumber(decimalText(included.reduce((total, row) => total + (parseCalculatorNumber(row[field]) ?? 0), 0), 3))
  const codes = new Set(included.map((row) => row.code).filter(Boolean)).size
  // Щелчок по фото открывает все фото строки, а не только два показанных.
  const [lightbox, setLightbox] = useState<{ photos: string[]; index: number } | null>(null)
  return <><table className="dir-table gl-table" ref={tableRef}>
    <colgroup>{['no', 'photo', 'model', 'name', 'code', 'brand', 'places', 'pairs', 'gross', 'price', 'cost', 'payment'].map((name) => <col key={name} className={`gl-col-${name}`} />)}</colgroup>
    <thead><tr>
      <th scope="col">№</th><th scope="col">Фото</th><th scope="col">Модель</th><th scope="col">Наименование</th><th scope="col">Код ТН ВЭД</th><th scope="col">Марка</th>
      <th scope="col" className="c-num">Мест</th><th scope="col" className="c-num">Пар</th><th scope="col" className="c-num">Брутто, кг</th>
      <th scope="col" className="c-num">Цена, USD</th><th scope="col" className="c-num">Стоимость, USD</th><th scope="col" className="c-num">К оплате, KZT</th>
    </tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index} className={row.excluded ? 'gl-off' : undefined}>
      <td className="gl-no">{index + 1}</td>
      <td><div className="gl-photos">{row.photos.slice(0, 2).map((photo, at) => <button key={at} type="button" aria-label={`Открыть фото ${at + 1}, ${row.model || `строка ${index + 1}`}`}
        onClick={() => setLightbox({ photos: row.photos, index: at })}><img src={photo} alt="" /></button>)}</div></td>
      <td><div className="gl-model"><span title={row.model}>{row.model || '—'}</span>{row.isNew && <span className="gl-tag">новая</span>}</div></td>
      <td>{row.name}{row.note && <div className="gl-note" title={row.note}>{row.note}</div>}</td>
      <td><code>{row.code ? formatCode(row.code) : '—'}</code></td>
      <td><input className="gl-cell" aria-label={`Марка, ${row.model || `строка ${index + 1}`}`} placeholder="—" value={row.brand} onChange={(event) => onBrand(index, event.target.value)}
        onBlur={() => { if (row.brand !== row.brand.trim()) onBrand(index, row.brand.trim()) }} /></td>
      <td className="c-num">{shown(row.places)}</td>
      <td className="c-num">{shown(row.pairs)}</td>
      <td className="c-num">{shown(row.grossKg)}</td>
      <td className="c-num gl-price">{row.price ?? '—'}</td>
      <td className="c-num">{shown(row.cost)}</td>
      <td className="c-num gl-payment">{shown(row.payment)}</td>
    </tr>)}</tbody>
    <tfoot><tr>
      <td colSpan={2} />
      <th scope="row">Итого</th>
      <td colSpan={3} className="gl-count">{included.length} {plural(included.length, 'строка', 'строки', 'строк')} · {codes} {plural(codes, 'код', 'кода', 'кодов')} ТН ВЭД</td>
      <td className="c-num">{sum('places')}</td><td className="c-num">{sum('pairs')}</td><td className="c-num">{sum('grossKg')}</td>
      <td />
      <td className="c-num">{shown(totalCost)}</td><td className="c-num">{shown(totalPayment)}</td>
    </tr></tfoot>
  </table>
    {lightbox && <PhotoLightbox photos={lightbox.photos} startIndex={lightbox.index} onClose={() => setLightbox(null)} />}
  </>
}
