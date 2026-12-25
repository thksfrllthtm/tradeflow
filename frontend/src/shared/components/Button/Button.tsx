import { ButtonHTMLAttributes, ChangeEvent, ReactNode, Ref } from 'react'

// Кнопки — обёртки над классами из base.css (button / .secondary / .danger / .button-link / .icon-button, .sm / .lg / .xs).
// Переносить на них можно постепенно: свёрстанная вручную <button className="secondary sm"> выглядит так же.

// danger-solid — залитая красная главная кнопка шага «исправить ошибки»; удаление — по-прежнему danger.
type Variant = 'primary' | 'secondary' | 'danger' | 'danger-solid' | 'link'
type Size = 'sm' | 'md' | 'lg'

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')
const variantClass = (variant: Variant) => variant === 'secondary' ? 'secondary' : variant === 'danger' ? 'danger' : variant === 'danger-solid' ? 'danger-solid' : variant === 'link' ? 'button-link' : ''

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant
  size?: Size
  icon?: ReactNode
  // Идёт действие: кнопка недоступна, слева спиннер. Ширина не меняется — подписи в покое и при загрузке
  // лежат друг на друге (.btn-swap). Без loadingText при загрузке остаётся прежняя подпись.
  loading?: boolean
  loadingText?: ReactNode
  ref?: Ref<HTMLButtonElement>
}

export function Button({ variant = 'primary', size = 'md', icon, loading, loadingText, className, disabled, children, type = 'button', ...rest }: ButtonProps) {
  // Значок рядом с подписью — в строку с промежутком (.with-icon), класс на месте вызова не нужен.
  const classes = cx(variantClass(variant), size !== 'md' && size, Boolean(icon) && 'with-icon', className) || undefined
  const idle = <>{icon}{children}</>
  return <button {...rest} type={type} className={classes} disabled={disabled || loading} aria-busy={loading || undefined}>
    {loading === undefined ? idle : <span className="btn-swap">
      <span aria-hidden={loading}>{idle}</span>
      <span aria-hidden={!loading}><span className="spinner" aria-hidden="true" />{loadingText ?? children}</span>
    </span>}
  </button>
}

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  // Подпись для скринридера (aria-label) — обязательна: на кнопке только значок.
  label: string
  children: ReactNode
  // lg (40) — только стрелки в просмотре фото.
  size?: 'xs' | 'sm' | 'md' | 'lg'
  // ghost — без рамки; danger — красная при наведении; photo — круглая тёмная поверх фото.
  tone?: 'outline' | 'ghost' | 'danger' | 'photo'
  // Идёт действие: вместо значка спиннер, кнопка недоступна.
  loading?: boolean
  // Подсказка при наведении и фокусе (TooltipLayer); по умолчанию — title, иначе label. false — без подсказки.
  tooltip?: string | false
  ref?: Ref<HTMLButtonElement>
}

// title не выводится: его текст (или label) показывает подсказка TooltipLayer — при наведении и при фокусе.
export function IconButton({ label, size = 'md', tone = 'outline', loading, tooltip, title, className, children, disabled, type = 'button', ...rest }: IconButtonProps) {
  return <button {...rest} type={type} aria-label={label} data-tip={tooltip === false ? undefined : tooltip ?? title ?? label} disabled={disabled || loading} aria-busy={loading || undefined}
    className={cx('icon-button', size !== 'md' && size, tone === 'ghost' && 'ghost', tone === 'danger' && 'danger', tone === 'photo' && 'on-photo', className)}>
    {loading ? <span className="spinner" aria-hidden="true" /> : children}
  </button>
}

type FileButtonProps = {
  accept?: string
  multiple?: boolean
  onChange: (event: ChangeEvent<HTMLInputElement>) => void
  children: ReactNode
  variant?: 'primary' | 'secondary' | 'link' | 'icon'
  size?: Size
  // Идёт чтение файла: кнопка недоступна, слева спиннер. С busyText подпись на время чтения меняется,
  // а ширина кнопки — нет (обе подписи лежат друг на друге, как у Button loadingText).
  busy?: boolean
  busyText?: ReactNode
  disabled?: boolean
  className?: string
  title?: string
  // Подпись для скринридера, если на кнопке только значок.
  label?: string
  inputRef?: Ref<HTMLInputElement>
}

// Кнопка выбора файла: <label> со скрытым полем. Фокус и Enter/Space — у поля, рамка фокуса — у кнопки.
// Значок (variant="icon") — подсказка TooltipLayer из title или label вместо title.
export function FileButton({ accept, multiple, onChange, children, variant = 'secondary', size = 'md', busy, busyText, disabled, className, title, label, inputRef }: FileButtonProps) {
  const off = disabled || busy
  const look = variant === 'icon' ? cx('icon-button', size !== 'md' && size) : variant === 'link' ? 'button-link' : cx(variant === 'secondary' && 'secondary', size !== 'md' && size)
  // У <label> нет :disabled — вид «недоступно» даёт .is-disabled; основная кнопка без класса — фон берём от button.
  return <label className={cx('file-button', look, variant === 'primary' && 'file-button-primary', off && 'is-disabled', className)} title={variant === 'icon' ? undefined : title}
    data-tip={variant === 'icon' ? title ?? label : undefined} aria-busy={busy || undefined}>
    {busyText === undefined
      ? <>{busy && <span className="spinner" aria-hidden="true" />}{children}</>
      : <span className="btn-swap">
        <span aria-hidden={busy || undefined}>{children}</span>
        <span aria-hidden={!busy}><span className="spinner" aria-hidden="true" />{busyText}</span>
      </span>}
    <input ref={inputRef} type="file" accept={accept} multiple={multiple} disabled={off} aria-label={label} onChange={onChange} />
  </label>
}
