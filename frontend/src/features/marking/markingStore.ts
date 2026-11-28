import { MarkingResult } from './markingApi'

// Текущий разбор хранится в IndexedDB браузера вместе с файлом (File сохраняется как есть — нужен для смены
// листа), поэтому переживает обновление страницы и переходы между разделами. Своя запись у каждого
// пользователя; заменяется следующим файлом.
export type SavedMarking = { file: File | null; result: MarkingResult | null }

const DATABASE = 'marking'
const STORE = 'current'

function open(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB недоступен'))
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Не удалось открыть хранилище маркировок'))
  })
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const database = await open()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, mode)
    const request = action(transaction.objectStore(STORE))
    transaction.oncomplete = () => { database.close(); resolve(request.result as T) }
    transaction.onerror = transaction.onabort = () => { database.close(); reject(transaction.error ?? new Error('Ошибка хранилища маркировок')) }
  })
}

const key = (userId: number) => `user-${userId}`

export const markingStore = {
  load: (userId: number) => run<SavedMarking | undefined>('readonly', (store) => store.get(key(userId))),
  save: (userId: number, value: SavedMarking) => run<unknown>('readwrite', (store) => store.put(value, key(userId))),
}
