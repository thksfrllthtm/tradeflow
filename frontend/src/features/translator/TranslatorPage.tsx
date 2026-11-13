import { useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { EmptyRow, NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { useDebouncedValue } from '@/shared/hooks/useDebouncedValue'
import { formatRuDate } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { User } from '@/shared/types/user'
import { Link } from '@/shared/router/Link'
import { navigate, paths } from '@/shared/router/router'
import { documentStatusLabels, documentStatusTone, languageLabel, TranslatorDocument, translatorApi } from './translatorApi'
import { UploadDrawer } from './UploadDrawer'
import '@/shared/styles/list-page.css'
import './translator.css'

// «Переводчик»: список документов Word и Excel всех сотрудников с прогрессом подтверждения перевода.
export function TranslatorPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [query, setQuery] = useState('')
  const search = useDebouncedValue(query.trim(), 300)
  const [items, setItems] = useState<TranslatorDocument[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    translatorApi.list(search)
      .then((list) => { if (active) setItems(list) })
      .catch((reason) => { if (active) setError(errorMessage(reason)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [search])

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="translator" onLogout={onLogout} />
    <section className="directory-page tr-page">
      <PageHead title="Переводчик" count={items.length > 0 ? items.length : undefined}
        subtitle="Перевод документов Word (.docx) и книг Excel (.xlsx) по абзацам и строкам: правка на сайте, выгрузка файла с исходным форматированием."
        actions={<button type="button" className="dir-add" onClick={() => setUploadOpen(true)}>Загрузить документ</button>} />
      {error && <Alert>{error}</Alert>}
      <div className="dir-toolbar">
        <SearchField value={query} onChange={setQuery} placeholder="Поиск по названию" label="Поиск документов" />
      </div>
      <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
        <table className="sheet sheet-rownum dir-table tall tr-table">
          <thead><tr><th>Документ</th><th className="tr-langs-col">Языки</th><th className="tr-who-col">Загрузил</th><th className="tr-progress-col">Подтверждено</th><th className="tr-status-col">Статус</th></tr></thead>
          <tbody>
            {items.length === 0 ? <EmptyRow colSpan={5}>{loading ? 'Загружаем…' : search ? NOTHING_FOUND : 'Документов пока нет. Загрузите .docx или .xlsx, чтобы перевести.'}</EmptyRow>
              : items.map((item) => <tr key={item.id} onClick={() => navigate(paths.translator(item.id))}>
                <td><Link className="dir-name" href={paths.translator(item.id)} title={`${item.name}.${item.format}`} onClick={(event) => event.stopPropagation()}>{item.name}<small className="tr-ext">.{item.format}</small></Link></td>
                <td className="tr-langs-col">{languageLabel(item.sourceLang)} → {languageLabel(item.targetLang)}</td>
                <td className="tr-who-col"><span>{item.createdByName || '—'}</span><small><time dateTime={item.createdAt}>{formatRuDate(item.createdAt.slice(0, 10))}</time></small></td>
                <td className="tr-progress-col">
                  <ProgressBar value={item.confirmedCount} max={item.segmentCount} label="Подтверждено" />
                  <small>{item.confirmedCount} из {item.segmentCount}</small>
                </td>
                <td className="tr-status-col"><span className={`status-dot ${documentStatusTone[item.status]}`}>{documentStatusLabels[item.status]}</span></td>
              </tr>)}
          </tbody>
        </table>
      </div>
    </section>
    {uploadOpen && <UploadDrawer onClose={() => setUploadOpen(false)} onUploaded={(id) => navigate(paths.translator(id))} />}
  </main>
}
