import { useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { errorMessage } from '@/shared/lib/errorMessage'
import { TaggedText } from './TaggedText'
import { Segment, SegmentVersion, translatorApi } from './translatorApi'

const formatTime = (value: string) => new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))

// История версий перевода сегмента: кто и когда менял; любую версию можно вернуть (это новая правка).
export function HistoryDrawer({ segment, onClose, onRestore }: { segment: Segment; onClose: () => void; onRestore: (text: string) => Promise<void> }) {
  const [versions, setVersions] = useState<SegmentVersion[] | null>(null)
  const [error, setError] = useState('')
  // Какую версию возвращаем — спиннер на её кнопке, остальные недоступны.
  const [restoring, setRestoring] = useState<string | null>(null)
  const busy = restoring !== null

  useEffect(() => {
    translatorApi.history(segment.id).then(setVersions).catch((reason) => setError(errorMessage(reason)))
  }, [segment.id])

  async function restore(text: string) {
    setRestoring(text)
    try {
      await onRestore(text)
      onClose()
    } catch (reason) {
      setError(errorMessage(reason))
      setRestoring(null)
    }
  }

  const current = segment.targetText || segment.mtText
  const restoreButton = (text: string) => text === current
    ? <small className="tr-history-current">Текущая</small>
    : <Button variant="secondary" size="sm" onClick={() => void restore(text)} disabled={busy} loading={restoring === text}>Вернуть</Button>

  return <Drawer title="История перевода" subtitle={<TaggedText text={segment.sourceText} tags={segment.tags} />} onClose={() => { if (!busy) onClose() }}>
    {error && <Alert>{error}</Alert>}
    {versions === null && !error && <p className="drawer-hint">Загружаем…</p>}
    <ol className="tr-history">
      {versions?.map((version) => <li key={version.id}>
        <div><TaggedText text={version.targetText} tags={segment.tags} /></div>
        <footer><small>{version.changedByName || '—'} · <time dateTime={version.changedAt}>{formatTime(version.changedAt)}</time></small>{restoreButton(version.targetText)}</footer>
      </li>)}
      {segment.mtText && <li>
        <div><TaggedText text={segment.mtText} tags={segment.tags} /></div>
        <footer><small>Машинный перевод</small>{restoreButton(segment.mtText)}</footer>
      </li>}
    </ol>
    {versions?.length === 0 && !segment.mtText && <p className="drawer-hint">Правок пока не было.</p>}
  </Drawer>
}
