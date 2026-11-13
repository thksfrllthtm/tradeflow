import { Toast } from '@/shared/components/Toast/Toast'
import { GoodsItemInput } from '@/shared/types/goods'

// «Отменить» (previous — строки до смены кода) или ошибка (failed).
export type CodeNoticeState = { text: string; failed?: boolean; previous?: GoodsItemInput[] }

type Props = { notice: CodeNoticeState; loading: boolean; onUndo: (previous: GoodsItemInput[]) => void; onClose: () => void }

// Тост после смены кода на этапе результата: с «Отменить» скрывается сам через 8 секунд, «Прежний код возвращён» — через 5,
// ошибка — висит, пока не закроют.
// Пока идёт расчёт, «Отменить» нет.
export function CodeNotice({ notice, loading, onUndo, onClose }: Props) {
  const { previous } = notice
  return <Toast tone={notice.failed ? 'error' : 'ok'} onClose={onClose} duration={previous ? 8000 : undefined}
    action={previous && !loading ? { label: 'Отменить', onClick: () => onUndo(previous) } : undefined}>
    {notice.text}
  </Toast>
}
