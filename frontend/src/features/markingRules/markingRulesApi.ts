import { request } from '@/shared/api/client'

// Строка правила: сочетание «материал верха + вид обуви» → коды для файла маркировок обуви.
export type RuleGroup = {
  upper: string[]
  kinds: string[]
  kpved: string
  gpc: string
  // ТН ВЭД: размеры 37 и ниже; 38 и выше — женская и мужская ("" — кода нет, человек укажет сам).
  small: string
  women: string
  men: string
}
// kind: "" | "Декларация" | "Сертификат"; даты "YYYY-MM-DD" или "".
export type RuleDocument = { kind: string; number: string; from: string; to: string }
export type RuleProducer = { name: string; address: string; taxId: string }
export type RuleProfile = { document: RuleDocument; producer: RuleProducer }
export type Rules = { groups: RuleGroup[]; adult: RuleProfile; child: RuleProfile }

// Пустой список сервер может отдать как null.
const rules = (body: Rules): Rules => ({
  ...body,
  groups: (body.groups ?? []).map((group) => ({ ...group, upper: group.upper ?? [], kinds: group.kinds ?? [] })),
})

export const markingRulesApi = {
  rules: () => request<Rules>('/api/marking/rules').then(rules),
  save: (body: Rules) => request<Rules>('/api/marking/rules', { method: 'PUT', body: JSON.stringify(body) }).then(rules),
}
