// Полоса прогресса: 6px, скругление 999px, дорожка --tf-border-inner, заполнение --tf-green (или по тону);
// tip — подсказка при наведении (data-tip).
export function ProgressBar({ value, max = 100, label, tone, className, tip }: { value: number; max?: number; label: string; tone?: 'ok' | 'warn' | 'error'; className?: string; tip?: string }) {
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0
  return <div className={['progress', tone, className].filter(Boolean).join(' ')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} data-tip={tip}>
    <span style={{ transform: `scaleX(${share})` }} />
  </div>
}
