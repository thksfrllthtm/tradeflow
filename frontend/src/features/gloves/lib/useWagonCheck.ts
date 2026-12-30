import { useEffect, useState } from 'react'
import { requestErrorMessage } from '@/features/goods/lib/requestErrorMessage'
import { GloveWagon } from '@/shared/types/goods'
import { GloveCheckRow, glovesApi } from '../glovesApi'

// Сверка строк с файлом вагона: расхождения текстом; null — ещё сверяем или сверять не с чем. Повторяется (с паузой), когда
// меняются коды строк или файл вагона.
export function useWagonCheck(rows: GloveCheckRow[], wagon: GloveWagon | null) {
  const [warnings, setWarnings] = useState<string[] | null>(null)
  const request = wagon && JSON.stringify({ rows: rows.map(({ code, places, pairs, grossKg }) => ({ code, places, pairs, grossKg })), wagon })
  useEffect(() => {
    setWarnings(null)
    if (!request) return
    let current = true
    const timer = window.setTimeout(() => {
      const body = JSON.parse(request) as { rows: GloveCheckRow[]; wagon: GloveWagon }
      glovesApi.check(body.rows, body.wagon)
        .catch((reason) => [`Сверка с файлом вагона не сделана: ${requestErrorMessage(reason)}`])
        .then((list) => { if (current) setWarnings(list) })
    }, 400)
    return () => { current = false; window.clearTimeout(timer) }
  }, [request])
  return warnings
}
