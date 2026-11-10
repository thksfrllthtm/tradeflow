import type { AgentResult } from '@/features/goods/agent/agentApi'

// Подходящие коды ответа с вердиктами — по ним видно, поменялся ли ответ после уточнения.
export function mainCodes(result: AgentResult): string {
  return result.candidates.filter((candidate) => candidate.verdict !== 'no').map((candidate) => `${candidate.code}:${candidate.verdict}`).join(',')
}

// Коды для строки «Код без изменений»: в ответе на уточнение о документах — код, по которому они получены;
// в другом ответе на уточнение — подходящие коды без «возможно»; у старых ответов — все прежние.
export function keptCodes(result: AgentResult): string[] {
  const main = result.candidates.filter((candidate) => candidate.verdict !== 'no')
  if (result.followUp?.documentsCode) return [result.followUp.documentsCode]
  const fits = main.filter((candidate) => candidate.verdict === 'fits')
  return (result.followUp && fits.length > 0 ? fits : main).map((candidate) => candidate.code)
}

// Ответ на уточнение считается повтором прошлого, если тексты почти совпадают по словам (Жаккар ≥ 0.8):
// тогда вместо пересказа показывается «Ответ тот же».
export function sameAnswer(current: string, previous: string): boolean {
  const words = (text: string) => new Set(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((word) => word.length > 2))
  const left = words(current)
  const right = words(previous)
  if (left.size === 0 || right.size === 0) return false
  let common = 0
  for (const word of left) if (right.has(word)) common++
  return common / (left.size + right.size - common) >= 0.8
}
