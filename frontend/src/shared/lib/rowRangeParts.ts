// [2,3,4,5,9] → [{ label: "2–5", first: 2 }, { label: "9", first: 9 }]
export function rowRangeParts(rows: number[]) {
  const sorted = [...rows].sort((a, b) => a - b)
  const parts: { label: string; first: number }[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]
    while (sorted[i + 1] === sorted[i] + 1) i++
    parts.push({ label: start === sorted[i] ? String(start) : `${start}–${sorted[i]}`, first: start })
  }
  return parts
}
