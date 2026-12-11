import { request } from '@/shared/api/client'

// Товар кода: строки одного товара (тот же код и название) склеены, у товара одна цена.
// unitPrice — подобранная цена товара (только для проверки цен).
type PriceProductInput = { id: string; name: string; quantity: number; places?: number; grossKg?: number; netKg?: number; unitPrice?: number }
export type PriceGroupInput = { code: string; unit: string; products: PriceProductInput[] }
export type SuggestedPrice = { id: string; code: string; unitPrice: number; reason: string }
type UnitPrice = { code: string; unitPrice: number }
export type PriceAIProvider = 'deepseek' | 'claude'
export type PriceAISettings = { provider: PriceAIProvider; options: { provider: PriceAIProvider; model: string; models?: string[]; available: boolean }[] }

// Подсказки для распределения бюджета: цена каждого товара от ИИ (DeepSeek или Claude — выбирает
// администратор в «Обновлении данных») и цены за единицу
// из прошлых смет. Бюджет на сервер не отправляется — итоговые цены считает браузер.
export const pricingApi = {
  suggestPrices: async (groups: PriceGroupInput[]) =>
    (await request<{ prices: SuggestedPrice[] }>('/api/estimates/price-weights', { method: 'POST', body: JSON.stringify({ currency: 'USD', groups }) })).prices,
  // Проверка подобранных цен (у товаров unitPrice): ИИ возвращает только явные выбросы, пусто — выбросов нет.
  checkPrices: async (groups: PriceGroupInput[]) =>
    (await request<{ prices: SuggestedPrice[] }>('/api/estimates/price-check', { method: 'POST', body: JSON.stringify({ currency: 'USD', groups }) })).prices,
  priceHistory: async (estimateId: number, codes: string[]) =>
    (await request<{ prices: UnitPrice[] }>('/api/estimates/price-history', { method: 'POST', body: JSON.stringify({ estimateId, codes }) })).prices,
  priceAI: () => request<PriceAISettings>('/api/pricing-ai'),
  // model — модель этого провайдера: сервер сохраняет её и делает провайдера текущим. Без model — только провайдер.
  setPriceAI: (provider: PriceAIProvider, model?: string) =>
    request<PriceAISettings>('/api/pricing-ai', { method: 'PUT', body: JSON.stringify(model ? { provider, model } : { provider }) }),
}
