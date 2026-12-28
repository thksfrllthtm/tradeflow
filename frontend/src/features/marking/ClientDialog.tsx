import { FormEvent, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { CheckIcon, CloseIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { errorMessage } from '@/shared/lib/errorMessage'
import { Importer, importerShipmentsApi } from './importerShipmentsApi'
import { MarkingClient, markingApi } from './markingApi'
import '@/shared/styles/drawer.css'

// Окно «Клиент заказа»: выбор аккаунта с ролью «Клиент» — при создании заказа и в созданном (current — его клиент).
// admin — смотрит администратор: клиентов добавляет он. action — подпись кнопки; busy и error — запрос после выбора (окно остаётся открытым).
// note — чем выбор кончится (нет — без пояснения). withImporter — заказ создаёт поставщик или клиент: обязателен и импортёр
// (один — выбран сразу), окно — «Клиент и импортёр». me — заказ создаёт сам клиент: клиент заказа — он (поля «Клиент» нет,
// список клиентов не запрашивается), выбирает только импортёра, окно — «Импортёр заказа».
export function ClientDialog({ admin = false, withImporter = false, me, subtitle, action, current, busy = false, error = '', note, onCancel, onPick }: {
  admin?: boolean; withImporter?: boolean; me?: MarkingClient; subtitle: string; action: string; current?: number | null; busy?: boolean; error?: string; note?: string
  onCancel: () => void; onPick: (client: MarkingClient, importerId?: number) => void
}) {
  // null — список ещё не пришёл.
  const [clients, setClients] = useState<MarkingClient[] | null>(me ? [me] : null)
  const [importers, setImporters] = useState<Importer[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [clientId, setClientId] = useState(me ? String(me.id) : current ? String(current) : '')
  const [importerId, setImporterId] = useState('')
  const picked = clients?.find((client) => String(client.id) === clientId)
  const importer = importers?.find((item) => String(item.id) === importerId)
  const ready = picked !== undefined && picked.id !== current && (!withImporter || importer !== undefined)
  const own = me !== undefined

  useEffect(() => {
    if (!own) markingApi.clients().then(setClients, (reason) => { setClients([]); setLoadError(errorMessage(reason)) })
    if (withImporter) importerShipmentsApi.importers().then((list) => {
      setImporters(list)
      if (list.length === 1) setImporterId(String(list[0].id))
    }, (reason) => { setImporters([]); setLoadError(errorMessage(reason)) })
  }, [withImporter, own])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready && !busy) onPick(picked, importer?.id)
  }

  return <Modal title={own ? 'Импортёр заказа' : withImporter ? 'Клиент и импортёр' : 'Клиент заказа'} subtitle={subtitle} onClose={() => { if (!busy) onCancel() }} width={440}
    footer={<>
      <Button variant="secondary" icon={<CloseIcon />} onClick={onCancel} disabled={busy}>Отмена</Button>
      <Button type="submit" form="mkl-client-form" icon={<CheckIcon />} disabled={!ready} loading={busy}>{action}</Button>
    </>}>
    {note && <p className="mk-marks-note">{note}</p>}
    <form id="mkl-client-form" onSubmit={submit}>
      {error && <Alert>{error}</Alert>}
      {loadError ? <Alert>{loadError}</Alert>
        : !clients || withImporter && !importers ? <p className="loading-text" role="status">Загружаем…</p>
        : clients.length === 0 ? <p>Клиентов пока нет — {admin ? 'добавьте сотрудника с ролью «Клиент»' : 'попросите администратора добавить клиента'}</p>
        : importers?.length === 0 ? <p>Импортёров пока нет — попросите администратора добавить импортёра</p>
        : <>
          {!own && <label className="drawer-field"><span>Клиент</span>
            <select value={picked ? clientId : ''} required autoFocus onChange={(event) => setClientId(event.target.value)}>
              <option value="" disabled>Выберите</option>
              {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
            </select>
          </label>}
          {importers && <label className="drawer-field"><span>Импортёр</span>
            <select value={importerId} required autoFocus={own} onChange={(event) => setImporterId(event.target.value)}>
              <option value="" disabled>Выберите</option>
              {importers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>}
        </>}
    </form>
  </Modal>
}
