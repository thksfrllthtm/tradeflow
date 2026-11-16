import { KeyboardEvent, useEffect, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button, FileButton, IconButton } from '@/shared/components/Button/Button'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { NOTHING_FOUND_SHORT } from '@/shared/components/EmptyState/EmptyState'
import { CloseIcon, SaveIcon } from '@/shared/components/icons'
import { Popover } from '@/shared/components/Popover/Popover'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { NctModuleStatus, NctSettings, NctUnit, nctApi } from './nctApi'

const dictionaryLabels = { oktru: 'ОКТРУ', country: 'Страны', measure_unit: 'Единицы измерения' } as const

// Справочники НКТ (из шаблона импорта портала или из API) и настройки переноса инвойса в заявку.
// Меняет только администратор (на сервере — requireAdmin), бухгалтер видит их для просмотра.
export function SettingsDrawer({ canEdit, onClose }: { canEdit: boolean; onClose: () => void }) {
  const [status, setStatus] = useState<NctModuleStatus | null>(null)
  const [settings, setSettings] = useState<NctSettings | null>(null)
  const [busy, setBusy] = useState('')
  // Не пришли данные панели — сообщение в панели; ошибка действия — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [units, setUnits] = useState<NctUnit[]>([])

  useEffect(() => {
    Promise.all([nctApi.status(), nctApi.settings()])
      .then(([moduleStatus, saved]) => { setStatus(moduleStatus); setSettings(saved) })
      .catch((reason) => setLoadError(errorMessage(reason)))
    nctApi.units().then(setUnits).catch(() => undefined)
  }, [])

  async function run(label: string, action: () => Promise<string>) {
    setBusy(label); setError(''); setNotice('')
    try {
      setNotice(await action())
      setStatus(await nctApi.status())
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy('')
    }
  }

  const counts = (result: Record<string, number>) => Object.entries(result)
    .map(([key, count]) => `${dictionaryLabels[key as keyof typeof dictionaryLabels] ?? key}: ${count.toLocaleString('ru-RU')}`).join(', ')

  const save = () => settings && void run('save', async () => {
    setSettings(await nctApi.saveSettings(settings))
    return 'Настройки сохранены'
  })

  const footer = <>
    <button type="button" className="secondary" onClick={onClose} disabled={busy !== ''}>Закрыть</button>
    {canEdit && <Button onClick={save} disabled={!settings || busy !== ''} loading={busy === 'save'} loadingText="Сохраняем…" icon={<SaveIcon />}>Сохранить настройки</Button>}
  </>

  return <Drawer title="Справочники и настройки НКТ" onClose={() => { if (!busy) onClose() }} footer={footer}>
    <section className="drawer-section">
      <h3>Подключение</h3>
      {status && <ul className="nct-facts">
        <li><span className={status.configured ? 'status-dot ok' : 'status-dot warn'}>{status.configured ? 'API НКТ подключён' : 'Ключи API НКТ не заданы'}</span>
          <small>{status.configured ? <>{status.companies.length === 1 ? 'компания' : 'компании'} {status.companies.join(', ')} · <code>{status.baseUrl}</code></> : <>переменная <code>NCT_API_KEY_&lt;компания&gt;</code> на сервере (например, <code>NCT_API_KEY_357</code>) — без неё отправка недоступна</>}</small></li>
        <li><span className={status.aiConfigured ? 'status-dot ok' : 'status-dot'}>{status.aiConfigured ? 'ОКТРУ подбирает ИИ' : 'ИИ не настроен'}</span>
          <small>{status.aiConfigured ? 'основная модель агента ТН ВЭД выбирает 3–5 кандидатов' : 'кандидаты ОКТРУ — только поиском по словам'}</small></li>
      </ul>}
    </section>
    <section className="drawer-section">
      <h3>Справочники</h3>
      {status && <ul className="nct-facts">{(Object.keys(dictionaryLabels) as (keyof typeof dictionaryLabels)[]).map((key) => <li key={key}>
        <span className={status.dictionaries[key] > 0 ? 'status-dot ok' : 'status-dot warn'}>{dictionaryLabels[key]}</span>
        <small>{status.dictionaries[key] > 0 ? status.dictionaries[key].toLocaleString('ru-RU') : 'не загружен'}</small>
      </li>)}</ul>}
      {canEdit && <><p className="nct-hint">Шаблон импорта с портала НКТ (.xlsx): листы OKTRU, «Страна происхождения», «Единица измерения». Страны и единицы можно обновить и из API НКТ.</p>
      <div className="nct-actions">
        <FileButton accept=".xlsx" disabled={busy !== ''} busy={busy === 'import'} busyText="Загружаем…" onChange={(event) => {
          const file = event.target.files?.[0]; event.target.value = ''
          if (file) void run('import', async () => `Загружено — ${counts(await nctApi.importDictionaries(file))}`)
        }}>
          Загрузить шаблон НКТ
        </FileButton>
        <Button variant="secondary" disabled={busy !== '' || !status?.configured} loading={busy === 'refresh'} loadingText="Обновляем…"
          onClick={() => void run('refresh', async () => `Обновлено из НКТ — ${counts(await nctApi.refreshDictionaries())}`)}>
          Страны и единицы из API НКТ
        </Button>
      </div></>}
    </section>
    {settings && <section className="drawer-section">
      <h3>Перенос инвойса в заявку</h3>
      <fieldset className="drawer-fields" disabled={!canEdit}>
        <UnitList settings={settings} units={units} onChange={setSettings} />
        <label className="drawer-field"><span>Автовыбор похожей карточки, % <em>0 — выключен, решает сотрудник</em></span>
          <input type="number" min={0} max={100} step={0.1} value={settings.autoDuplicateThreshold}
            onChange={(event) => setSettings({ ...settings, autoDuplicateThreshold: Number(event.target.value) || 0 })} />
        </label>
      </fieldset>
    </section>}
    {loadError && <Alert>{loadError}</Alert>}
    {notice && <Toast tone="ok" onClose={() => setNotice('')}>{notice}</Toast>}
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </Drawer>
}

// Единицы компании: название и код из справочника НКТ; отмеченная — для новых строк, остальные — выбор в строке
// партии. Добавить — поиском по справочнику (название или код), убрать — любую, кроме единицы по умолчанию.
function UnitList({ settings, units, onChange }: { settings: NctSettings; units: NctUnit[]; onChange: (settings: NctSettings) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const field = useRef<HTMLDivElement>(null)
  const codeOf = (name: string) => units.find((unit) => unit.name.toLowerCase() === name.toLowerCase())?.code

  // Ещё не добавленные единицы: сначала те, что начинаются с запроса, потом — содержат его; код — с начала.
  const q = query.trim().toLowerCase()
  const taken = new Set(settings.units.map((name) => name.toLowerCase()))
  const matches = units.filter((unit) => !taken.has(unit.name.toLowerCase()) && (unit.name.toLowerCase().includes(q) || unit.code.startsWith(q)))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))

  useEffect(() => { document.getElementById('nct-unit-menu')?.children[active]?.scrollIntoView({ block: 'nearest' }) }, [active])

  function add(unit?: NctUnit) {
    if (!unit) return
    onChange({ ...settings, units: [...settings.units, unit.name] })
    setQuery(''); setActive(0); setOpen(false)
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, matches.length - 1)) }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
    if (event.key === 'Enter') { event.preventDefault(); add(matches[active]) }
    if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false) }
  }

  return <div className="drawer-field">
    <span>Единицы измерения <em>отмеченная — для новых строк; в строке партии — выбор из списка</em></span>
    <ul className="nct-units" role="radiogroup" aria-label="Единица по умолчанию">
      {settings.units.map((name) => <li key={name}>
        <label>
          <input type="radio" name="nct-default-unit" checked={name === settings.measureUnit} onChange={() => onChange({ ...settings, measureUnit: name })} />
          <span>{name}</span>
          <code>{codeOf(name) ?? '—'}</code>
        </label>
        <IconButton tone="ghost" size="sm" label={`Убрать «${name}»`} disabled={name === settings.measureUnit}
          title={name === settings.measureUnit ? 'Единицу по умолчанию убрать нельзя — сначала отметьте другую' : 'Убрать'}
          onClick={() => onChange({ ...settings, units: settings.units.filter((item) => item !== name) })}><CloseIcon size={14} /></IconButton>
      </li>)}
    </ul>
    <div ref={field} className="nct-unit-add">
      <SearchField value={query} placeholder="Добавить единицу: название или код" label="Добавить единицу"
        role="combobox" aria-expanded={open} aria-controls="nct-unit-menu" aria-autocomplete="list"
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey}
        onChange={(value) => { setQuery(value); setActive(0); setOpen(true) }} />
      <Popover anchor={field} open={open} onClose={() => setOpen(false)} width="anchor" role="listbox" returnFocus={false} id="nct-unit-menu" label="Единицы справочника НКТ">
        {matches.length === 0 ? <p className="menu-label">{q ? `${NOTHING_FOUND_SHORT} — попробуйте другое слово или код` : 'Все единицы уже добавлены'}</p>
          : matches.map((unit, index) =>
            // mousedown без потери фокуса: иначе список закроется раньше щелчка
            <button key={unit.name} type="button" role="option" aria-selected={index === active} className="menu-item nct-unit-option"
              onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => add(unit)}>
              <span>{unit.name}</span><code>{unit.code}</code>
            </button>)}
      </Popover>
    </div>
  </div>
}
