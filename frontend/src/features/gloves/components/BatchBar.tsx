import { ReactNode } from 'react'
import { NumberField } from '@/shared/components/NumberField/NumberField'
import { GloveForm } from '../lib/createGloveEstimate'

// Поле кассы: «Подобрать цены» без кассы ставит в него курсор.
export const CASH_FIELD_ID = 'gl-cash'

type Props = {
  form: GloveForm
  onChange: (field: keyof GloveForm, value: string) => void
  onBlur?: (field: keyof GloveForm) => void
  // Файл поставщика и файл вагона: зоны загрузки или ссылки на сохранённые файлы.
  children: ReactNode
}

// Полоса «Партия»: два файла и реквизиты.
export function BatchBar({ form, onChange, onBlur, children }: Props) {
  const text = (field: 'number' | 'invoiceDate' | 'wagon', label: string, extra: { type?: string; placeholder?: string } = {}) => <label className={`gl-field ${field}`}>{label}
    <input {...extra} value={form[field]} onChange={(event) => onChange(field, event.target.value)} onBlur={() => onBlur?.(field)} /></label>
  const amount = (field: 'deliveryUsd' | 'cashUsd', label: string, id?: string) => <label className={`gl-field ${field}`}>{label}
    <NumberField id={id} value={form[field]} onChange={(value) => onChange(field, value)} onBlur={() => onBlur?.(field)} /></label>
  return <section className="card gl-bar" aria-label="Партия">
    {children}
    {text('number', 'Номер инвойса', { placeholder: 'GL-61' })}
    {text('invoiceDate', 'Дата инвойса', { type: 'date' })}
    {text('wagon', 'Номер вагона', { placeholder: 'если есть' })}
    {amount('deliveryUsd', 'Доставка, USD')}
    {amount('cashUsd', 'Касса, USD', CASH_FIELD_ID)}
  </section>
}
