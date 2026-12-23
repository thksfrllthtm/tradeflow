import { FormEvent, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { Modal } from '@/shared/components/Modal/Modal'
import { errorMessage } from '@/shared/lib/errorMessage'
import { MarkingClient, markingApi } from './markingApi'
import '@/shared/styles/drawer.css'

// Окно «Клиент заказа»: выбор аккаунта с ролью «Клиент» — при создании заказа и в созданном (current — его клиент).
// admin — смотрит администратор: клиентов добавляет он. action — подпись кнопки; busy и error — запрос после выбора (окно остаётся открытым).
// note — чем выбор кончится (нет — без пояснения).
export function ClientDialog({ admin = false, subtitle, action, current, busy = false, error = '', note, onCancel, onPick }: {
  admin?: boolean; subtitle: string; action: string; current?: number | null; busy?: boolean; error?: string; note?: string
  onCancel: () => void; onPick: (client: MarkingClient) => void
}) {
  // null — список ещё не пришёл.
  const [clients, setClients] = useState<MarkingClient[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [clientId, setClientId] = useState(current ? String(current) : '')
  const picked = clients?.find((client) => String(client.id) === clientId)

  useEffect(() => {
    markingApi.clients().then(setClients, (reason) => { setClients([]); setLoadError(errorMessage(reason)) })
  }, [])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (picked && picked.id !== current && !busy) onPick(picked)
  }

  return <Modal title="Клиент заказа" subtitle={subtitle} onClose={() => { if (!busy) onCancel() }} width={440}
    footer={<>
      <Button variant="secondary" onClick={onCancel} disabled={busy}>Отмена</Button>
      <Button type="submit" form="mkl-client-form" disabled={!picked || picked.id === current} loading={busy}>{action}</Button>
    </>}>
    {note && <p className="mk-marks-note">{note}</p>}
    <form id="mkl-client-form" onSubmit={submit}>
      {error && <Alert>{error}</Alert>}
      {loadError ? <Alert>{loadError}</Alert>
        : !clients ? <p className="loading-text" role="status">Загружаем…</p>
        : clients.length === 0 ? <p>Клиентов пока нет — {admin ? 'добавьте сотрудника с ролью «Клиент»' : 'попросите администратора добавить клиента'}</p>
        : <label className="drawer-field"><span>Клиент</span>
          <select value={picked ? clientId : ''} required autoFocus onChange={(event) => setClientId(event.target.value)}>
            <option value="" disabled>Выберите</option>
            {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select>
        </label>}
    </form>
  </Modal>
}
