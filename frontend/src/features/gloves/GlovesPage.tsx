import { FormEvent, useEffect, useState } from 'react'
import { requestAutoFit } from '@/features/goods/lib/autoFit'
import { requestErrorMessage } from '@/features/goods/lib/requestErrorMessage'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { NumberField } from '@/shared/components/NumberField/NumberField'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { Toast } from '@/shared/components/Toast/Toast'
import { todayIso } from '@/shared/lib/dates'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { navigate, paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { GloveName, GloveParseResult, GloveRow, glovesApi } from './glovesApi'
import { createGloveEstimate, GloveForm } from './lib/createGloveEstimate'
import '@/shared/styles/list-page.css'
import '@/shared/styles/drawer.css'
import './gloves.css'

const NO_WAGON = 'Файл вагона не загружен — сверка не сделана'
const isNumber = (value: string) => /^\d+(\.\d+)?$/.test(value)
const sameName = (a: GloveName, b: GloveName) => a.name === b.name && a.code === b.code

// Партия перчаток: файлы поставщика → проверка строк → обычная смета на шаге расчёта.
export function GlovesPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [detail, setDetail] = useState<File | null>(null)
  const [wagonFile, setWagonFile] = useState<File | null>(null)
  const [form, setForm] = useState<GloveForm>(() => ({ number: '', invoiceDate: todayIso(), cashUsd: '', deliveryUsd: '840', wagon: '' }))
  // saved — строки, как их вернул сервер: по ним видно, что изменили на странице.
  const [batch, setBatch] = useState<GloveParseResult & { saved: GloveRow[] } | null>(null)
  const [checkWarnings, setCheckWarnings] = useState<string[]>([])
  const [task, setTask] = useState<'' | 'read' | 'create'>('')
  const [error, setError] = useState('')
  const rows = batch?.rows ?? []
  const wagon = batch?.wagon ?? null

  const setField = (field: keyof GloveForm) => (value: string) => setForm((current) => ({ ...current, [field]: value }))
  const setRow = (index: number, patch: Partial<GloveRow>) =>
    setBatch((current) => current && { ...current, rows: current.rows.map((row, at) => at === index ? { ...row, ...patch } : row) })

  // Другой файл — прочитанные строки больше не от него.
  function pick(set: (file: File) => void) {
    return (file: File) => { set(file); setBatch(null) }
  }

  // Сверка с файлом вагона: после чтения файлов и после смены кода у строки.
  const codes = rows.map((row) => row.code).join('|')
  useEffect(() => {
    if (!wagon) { setCheckWarnings([]); return }
    let current = true
    const timer = window.setTimeout(() => {
      glovesApi.check(rows.map(({ code, places, pairs, grossKg }) => ({ code, places, pairs, grossKg })), wagon)
        .catch((reason) => [`Сверка с файлом вагона не сделана: ${requestErrorMessage(reason)}`])
        .then((warnings) => { if (current) setCheckWarnings(warnings) })
    }, 400)
    return () => { current = false; window.clearTimeout(timer) }
    // Из строк сверке важен только код: места, пары и вес на странице не меняются.
  }, [wagon, codes])

  async function read() {
    if (!detail) return
    setTask('read'); setError('')
    try {
      const parsed = await glovesApi.parse(detail, wagonFile)
      // У новой модели сразу выбрана подсказка ИИ.
      const parsedRows = parsed.rows.map((row) => row.name || !row.suggestion ? row : { ...row, name: row.suggestion.name, code: row.suggestion.code })
      // Выбранного наименования нет в списке — добавляем, иначе список показал бы пустой выбор.
      const names = [...parsed.names]
      for (const { name, code } of parsedRows) if (name && code && !names.some((item) => sameName(item, { name, code }))) names.push({ name, code })
      setCheckWarnings([])
      setBatch({ ...parsed, rows: parsedRows, names, saved: parsed.rows })
    } catch (reason) {
      setError(requestErrorMessage(reason))
    } finally {
      setTask('')
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (!batch || !ready || task) return
    if (!isNumber(form.cashUsd) || !(Number(form.cashUsd) > 0)) { setError('Укажите кассу числом больше нуля'); return }
    if (!isNumber(form.deliveryUsd)) { setError('Укажите доставку числом'); return }
    if (!form.number.trim()) { setError('Укажите номер инвойса'); return }
    setTask('create'); setError('')
    try {
      // В справочник — только новые и изменённые модели: остальные могли поправить, пока страница открыта.
      // Марка: правка сотрудника или новая для справочника. Пустая из-за «无品牌» в файле марку справочника не стирает.
      const changed = rows.flatMap((row, index) => {
        const before = batch.saved[index], brand = row.brand.trim(), untouched = brand === before.brand.trim()
        if (row.known && sameName(row, before) && untouched && (brand === '' || brand === row.savedBrand)) return []
        return [{ model: row.model, name: row.name, code: row.code, brand: brand === '' && untouched ? row.savedBrand : brand }]
      })
      if (changed.length > 0) await glovesApi.saveModels(changed)
      const id = await createGloveEstimate(rows, form)
      requestAutoFit(id)
      navigate(paths.goods(id))
    } catch (reason) {
      setError(requestErrorMessage(reason))
      setTask('')
    }
  }

  const ready = rows.length > 0 && rows.every((row) => row.name && row.code)
  const busy = task !== ''
  const warnings = batch ? [...(batch.warnings ?? []), ...(wagon ? checkWarnings : [NO_WAGON])] : []

  return <main className="app-shell directory-shell gl-shell">
    <AppHeader user={user} section="gloves" onLogout={onLogout} />
    <section className="directory-page">
      <PageHead title="Перчатки" />
      <div className="gl-files">
        <DropZone compact accept=".xlsx" label="Файл поставщика" title="Файл поставщика" hint="Перетащите файл .xlsx или нажмите" disabled={busy}
          onFile={pick(setDetail)} filled={detail?.name} />
        <DropZone compact accept=".xls,.xlsx" label="Файл вагона" title="Файл вагона" hint="Перетащите файл .xls / .xlsx или нажмите" disabled={busy}
          onFile={pick(setWagonFile)} filled={wagonFile?.name} onClear={() => { setWagonFile(null); setBatch(null) }} />
      </div>
      {/* Поля проверяет браузер при «Создать смету» (кнопка под таблицей — от этой же формы). */}
      <form id="gloves-form" className="gl-form" onSubmit={(event) => void create(event)}>
        <label className="drawer-field"><span>Номер инвойса</span>
          <input value={form.number} required placeholder="GL-61" disabled={busy} onChange={(event) => setField('number')(event.target.value)} /></label>
        <label className="drawer-field"><span>Дата инвойса</span>
          <input type="date" value={form.invoiceDate} required disabled={busy} onChange={(event) => setField('invoiceDate')(event.target.value)} /></label>
        <label className="drawer-field"><span>Касса, USD</span>
          <NumberField value={form.cashUsd} required disabled={busy} onChange={setField('cashUsd')} /></label>
        <label className="drawer-field"><span>Доставка, USD</span>
          <NumberField value={form.deliveryUsd} required disabled={busy} onChange={setField('deliveryUsd')} /></label>
        <label className="drawer-field"><span>Номер вагона</span>
          <input value={form.wagon} disabled={busy} onChange={(event) => setField('wagon')(event.target.value)} /></label>
        <Button variant={batch ? 'secondary' : 'primary'} disabled={!detail || busy} loading={task === 'read'} loadingText="Читаем…" onClick={() => void read()}>Прочитать файлы</Button>
      </form>

      {error && <Toast onClose={() => setError('')}>{error}</Toast>}
      {warnings.length > 0 && <Alert tone="warn"><ul className="gl-warnings">{warnings.map((text, index) => <li key={index}>{text}</li>)}</ul></Alert>}

      {batch && <>
        <div className="dir-table-wrap gl-table-wrap"><table className="dir-table gl-table">
          <thead><tr>
            <th>№</th><th>Перчатка</th><th>Упаковка</th><th>Модель</th><th className="c-num">Мест</th><th className="c-num">Пар</th><th className="c-num">Брутто, кг</th>
            <th>Наименование и код</th><th>Марка</th>
          </tr></thead>
          <tbody>{rows.map((row, index) => {
            const chosen = batch.names.findIndex((item) => sameName(item, row))
            return <tr key={index}>
              <td>{row.no}</td>
              <td className="gl-photo">{row.glovePhoto && <img src={row.glovePhoto} alt={`Перчатка ${row.model}`} />}</td>
              <td className="gl-photo">{row.packPhoto && <img src={row.packPhoto} alt={`Упаковка ${row.model}`} />}</td>
              <td>{row.model}</td>
              <td className="c-num">{formatRuNumber(row.places)}</td>
              <td className="c-num">{formatRuNumber(row.pairs)}</td>
              <td className="c-num">{formatRuNumber(row.grossKg)}</td>
              <td className="gl-name">
                <div>
                  <select aria-label={`Наименование и код, ${row.model}`} value={chosen < 0 ? '' : String(chosen)} disabled={busy}
                    onChange={(event) => { const { name, code } = batch.names[Number(event.target.value)]; setRow(index, { name, code }) }}>
                    <option value="" disabled>выберите</option>
                    {batch.names.map((item, at) => <option key={at} value={at}>{item.code} — {item.name}</option>)}
                  </select>
                  {!row.known && <span className="badge warn">новая модель</span>}
                </div>
                {!row.known && row.suggestion?.why && <small>{row.suggestion.why}</small>}
              </td>
              <td className="gl-brand"><input aria-label={`Марка, ${row.model}`} value={row.brand} disabled={busy} onChange={(event) => setRow(index, { brand: event.target.value })} /></td>
            </tr>
          })}</tbody>
        </table></div>
        <div className="gl-foot">
          <Button type="submit" form="gloves-form" disabled={!ready || busy} loading={task === 'create'} loadingText="Создаём смету…">Создать смету</Button>
        </div>
      </>}
    </section>
  </main>
}
