import { request } from '@/shared/api/client'

// Калькулятор утильсбора — POST /api/util-fee (backend/internal/service/utilfee). Суммы считает сервер.

export type UtilFeeKind = 'product' | 'packaging' | 'vehicle'
export type UtilFeePackagingInput = { material: string; massKg: string }
export type UtilFeeInput = {
  code: string
  mrp: string
  massKg: string
  packaging: UtilFeePackagingInput[]
  vehicleCategory: string
  fromBelarusRussia: boolean
}
export type UtilFeeMatch = { section: number; item: string; prefix: string; title: string; kind: UtilFeeKind; k?: string; note?: string; vehicleGroup?: string }
export type UtilFeeMaterial = { id: string; label: string; k: string }
export type UtilFeeVehicleCategory = { id: string; group: string; label: string; coef1: string; coef2: string }
export type UtilFeeResult = {
  code: string
  edition: string
  matches: UtilFeeMatch[]
  possible: UtilFeeMatch[]
  materials: UtilFeeMaterial[]
  vehicleCategories: UtilFeeVehicleCategory[] | null
  product: { massKg: string; k: string; amount: string } | null
  packaging: { index: number; material: string; label: string; k: string; massKg: string; amount: string }[]
  vehicle: { category: string; label: string; baseMrp: string; coefficient: string; amount: string } | null
  total: string
}

// Таблица по Excel: POST /api/util-fee/rows — нетто, упаковку и суммы по строкам считает сервер.
export type UtilFeeRowsInput = { mrp: string; packagingPercent: string; material: string; productWeight: 'net' | 'gross'; usdRate?: string; rows: { code: string; grossKg: string; netKg: string }[] }
export type UtilFeeRowResult = {
  code: string
  netKg: string
  netCalculated: boolean
  packagingKg: string
  matches: UtilFeeMatch[]
  possible: UtilFeeMatch[]
  product: string
  packaging: string
  total: string
  totalUsd: string
  error: string
  warnings: string[]
}
export type UtilFeeRowsResult = { rows: UtilFeeRowResult[]; product: string; packaging: string; total: string; totalUsd: string }

export type UtilFeeSection = { number: number; title: string; kind: UtilFeeKind; items: UtilFeeMatch[] }

export const utilFeeApi = {
  list: () => request<{ edition: string; sections: UtilFeeSection[]; materials: UtilFeeMaterial[] }>('/api/util-fee'),
  calculate: (input: UtilFeeInput) => request<UtilFeeResult>('/api/util-fee', { method: 'POST', body: JSON.stringify(input) }),
  calculateRows: (input: UtilFeeRowsInput) => request<UtilFeeRowsResult>('/api/util-fee/rows', { method: 'POST', body: JSON.stringify(input) }),
}
