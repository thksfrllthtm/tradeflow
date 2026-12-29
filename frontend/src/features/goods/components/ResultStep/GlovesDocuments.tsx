import { FormEvent, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { Modal } from '@/shared/components/Modal/Modal'
import { GlovesBatch } from '@/shared/types/goods'
import '@/shared/styles/drawer.css'

// Окно «Документы партии»: номер и дата инвойса и номер вагона (его часто узнают позже) перед скачиванием архива.
export function GlovesDocuments({ gloves, onClose, onDownload }: { gloves: GlovesBatch; onClose: () => void; onDownload: (gloves: GlovesBatch) => void }) {
  const [number, setNumber] = useState(gloves.number)
  const [invoiceDate, setInvoiceDate] = useState(gloves.invoiceDate)
  const [wagon, setWagon] = useState(gloves.wagon)
  const ready = number.trim() !== '' && invoiceDate !== ''

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready) onDownload({ ...gloves, number: number.trim(), invoiceDate, wagon: wagon.trim() })
  }

  return <Modal title="Документы партии" onClose={onClose} width={360}
    footer={<Button type="submit" form="gloves-documents-form" disabled={!ready}>Скачать</Button>}>
    <form id="gloves-documents-form" className="rs-gloves-form" onSubmit={submit}>
      <label className="drawer-field"><span>Номер инвойса</span>
        <input value={number} onChange={(event) => setNumber(event.target.value)} /></label>
      <label className="drawer-field"><span>Дата инвойса</span>
        <input type="date" value={invoiceDate} onChange={(event) => setInvoiceDate(event.target.value)} /></label>
      <label className="drawer-field"><span>Номер вагона</span>
        <input value={wagon} onChange={(event) => setWagon(event.target.value)} /></label>
    </form>
  </Modal>
}
