// Смета, у которой цены подберутся сами, как только она откроется на шаге расчёта (партия перчаток сразу после создания).
// Только в памяти вкладки: после перезагрузки страницы подбор запускают кнопкой.
let waitingId: number | null = null

export function requestAutoFit(id: number) { waitingId = id }

// Ждёт именно эта смета — признак снимается: подбор запускается один раз.
export function takeAutoFit(id: number) {
  if (waitingId !== id) return false
  waitingId = null
  return true
}
