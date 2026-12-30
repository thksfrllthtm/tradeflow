// Почему исходные файлы новой партии не сохранились: страница партии покажет это один раз. Только в памяти вкладки (как autoFit).
let waiting: { id: number; text: string } | null = null

export function setFilesNotice(id: number, text: string) { waiting = { id, text } }

export function takeFilesNotice(id: number) {
  if (waiting?.id !== id) return ''
  const { text } = waiting
  waiting = null
  return text
}
