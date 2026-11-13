import { Segmented } from '@/shared/components/Segmented/Segmented'

type Status = 'needs_review' | 'operator_verified'

// Статус проверки записи в форме: два варианта переключателем вместо выпадающего списка.
// canVerify = false — «Проверено» недоступно (ставит только администратор).
// Жёлтая точка у выбранного «Требует проверки» — ProductEntryPanel.css (по data-value).
export function StatusToggle({ value, onChange, canVerify = true }: { value: Status; onChange: (value: Status) => void; canVerify?: boolean }) {
  return <Segmented className="drawer-status" role="radiogroup" label="Статус проверки" value={value} onChange={onChange} options={[
    { value: 'needs_review', label: 'Требует проверки' },
    { value: 'operator_verified', label: 'Проверено', disabled: !canVerify, title: canVerify ? undefined : 'Отмечает только администратор' },
  ]} />
}
