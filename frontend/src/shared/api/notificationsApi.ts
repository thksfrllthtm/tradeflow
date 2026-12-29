import { request } from './client'

// Уведомление раздела «Маркировки»: title и detail — готовый текст с сервера, kind — вид события (куда ведёт щелчок),
// readAt: null — не прочитано. importerBillId — у ответа клиента импортёру: накладная логистики, из которой переданы коды.
export type AppNotification = { id: number; kind: string; title: string; detail: string; fileId: number | null; billId: number | null; importerBillId?: number; createdAt: string; readAt: string | null }

// Уведомлений в одной странице ответа; пришло столько — есть более старые.
export const NOTIFICATIONS_PAGE = 30

export const notificationsApi = {
  // Новые сверху; before — id последнего показанного, чтобы взять более старые. unread — непрочитанных всего.
  list: (before?: number) => request<{ items: AppNotification[]; unread: number }>(`/api/marking/notifications${before ? `?before=${before}` : ''}`),
  // Без id — прочитать все.
  read: (id?: number) => request<void>('/api/marking/notifications/read', { method: 'POST', body: JSON.stringify(id ? { ids: [id] } : {}) }),
}
