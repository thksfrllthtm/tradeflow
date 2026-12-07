// Новогоднее оформление: по умолчанию с 20 ноября по 14 января (по локальной дате).
// VITE_XMAS=1 — включить всегда, VITE_XMAS=0 — выключить.
export function inSeason(d: Date): boolean {
  const month = d.getMonth(), day = d.getDate()
  return (month === 10 && day >= 20) || month === 11 || (month === 0 && day <= 14)
}

const flag = import.meta.env.VITE_XMAS
export const xmasOn: boolean = flag === '1' ? true : flag === '0' ? false : inSeason(new Date())
