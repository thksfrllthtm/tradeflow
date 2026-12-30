import { useEffect, useRef, useState } from 'react'

// Ответ сервера для страницы: data — null, пока не пришёл или запрос упал (error — причина). Сменился key — запрос заново,
// прежние данные до ответа остаются (loading); показывается ответ только последнего запроса.
export function useLoaded<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({ data: null, error: null, loading: true })
  const asked = useRef(0)
  function reload() {
    const run = ++asked.current
    setState((now) => ({ ...now, loading: true }))
    const show = (data: T | null, error: unknown) => { if (run === asked.current) setState({ data, error, loading: false }) }
    load().then((data) => show(data, null), (reason) => show(null, reason))
  }
  useEffect(() => {
    reload()
    return () => { asked.current++ }
  }, [key])
  // Поправить показанное, не перечитывая.
  const update = (change: (data: T) => T) => setState((now) => now.data === null ? now : { ...now, data: change(now.data) })
  return { ...state, reload, update }
}

export type Loaded<T> = ReturnType<typeof useLoaded<T>>
