import { Toast } from '@/shared/components/Toast/Toast'
import { GoodsItemInput } from '@/shared/types/goods'

// «Отменить» (previous — строки до смены кода) или ошибка (failed).
export type CodeNoticeState = { text: string; failed?: boolean; previous?: GoodsItemInput[] }

type Props = { notice: CodeNoticeState; loading: boolean; onUndo: (previous: GoodsItemInput[]) => void; onClose: () => void }

// Тост после смены кода на этапе результата: удачный скрывается сам через 8 секунд, ошибка — висит, пока не закроют.
// Пока идёт расчёт, «Отменить» нет.
export function CodeNotice({ notice, loading, onUndo, onClose }: Props) {
  const { previous } = notice
  return <Toast tone={notice.failed ? 'error' : 'ok'} onClose={onClose} duration={notice.failed ? undefined : 8000}
    action={previous && !loading ? { label: 'Отменить', onClick: () => onUndo(previous) } : undefined}>
    {notice.text}
  </Toast>
}
