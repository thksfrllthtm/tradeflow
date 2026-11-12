import { KeyboardEvent, useEffect, useRef, useState } from 'react'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { CloseIcon, SearchIcon } from '@/shared/components/icons'
import { errorMessage } from '@/shared/lib/errorMessage'
import { NctModuleStatus, NctSettings, NctUnit, nctApi } from './nctApi'

const dictionaryLabels = { oktru: 'ОКТРУ', country: 'Страны', measure_unit: 'Единицы измерения' } as const

// Справочники НКТ (из шаблона импорта портала или из API) и настройки переноса инвойса в заявку.
export function SettingsDrawer({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<NctModuleStatus | null>(null)
  const [settings, setSettings] = useState<NctSettings | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [units, setUnits] = useState<NctUnit[]>([])

  useEffect(() => {
    Promise.all([nctApi.status(), nctApi.settings()])
      .then(([moduleStatus, saved]) => { setStatus(moduleStatus); setSettings(saved) })
      .catch((reason) => setError(errorMessage(reason)))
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
    <button type="button" onClick={save} disabled={!settings || busy !== ''}>{busy === 'save' ? 'Сохранение…' : 'Сохранить настройки'}</button>
  </>

  return <Drawer title="Справочники и настройки НКТ" onClose={() => { if (!busy) onClose() }} footer={footer}>
    <section className="drawer-section">
      <h3>Подключение</h3>
      {status && <ul className="nct-facts">
        <li><span className={status.configured ? 'status-dot ok' : 'status-dot warn'}>{status.configured ? 'API НКТ подключён' : 'Ключ API НКТ не задан'}</span>
          <small>{status.configured ? <code>{status.baseUrl}</code> : <>переменная <code>NCT_API_KEY</code> на сервере — без неё отправка недоступна</>}</small></li>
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
      <p className="nct-hint">Шаблон импорта с портала НКТ (.xlsx): листы OKTRU, «Страна происхождения», «Единица измерения». Страны и единицы можно обновить и из API НКТ.</p>
      <div className="nct-actions">
        <label className={busy ? 'secondary nct-file disabled' : 'secondary nct-file'}>
          <input type="file" accept=".xlsx" disabled={busy !== ''} onChange={(event) => {
            const file = event.target.files?.[0]; event.target.value = ''
            if (file) void run('import', async () => `Загружено — ${counts(await nctApi.importDictionaries(file))}`)
          }} />
          {busy === 'import' ? 'Загрузка…' : 'Загрузить шаблон НКТ'}
        </label>
        <button type="button" className="secondary" disabled={busy !== '' || !status?.configured}
          onClick={() => void run('refresh', async () => `Обновлено из НКТ — ${counts(await nctApi.refreshDictionaries())}`)}>
          {busy === 'refresh' ? 'Обновление…' : 'Страны и единицы из API НКТ'}
        </button>
      </div>
    </section>
    {settings && <section className="drawer-section">
      <h3>Перенос инвойса в заявку</h3>
      <UnitList settings={settings} units={units} onChange={setSettings} />
      <label className="drawer-field"><span>Автовыбор похожей карточки, % <em>0 — выключен, решает сотрудник</em></span>
        <input type="number" min={0} max={100} step={0.1} value={settings.autoDuplicateThreshold}
          onChange={(event) => setSettings({ ...settings, autoDuplicateThreshold: Number(event.target.value) || 0 })} />
      </label>
    </section>}
    {notice && <p className="nct-banner ok" role="status">{notice}</p>}
    {error && <p className="nct-banner error" role="alert">{error}</p>}
  </Drawer>
}

// Единицы компании: название и код из справочника НКТ; отмеченная — для новых строк, остальные — выбор в строке
// партии. Добавить — поиском по справочнику (название или код), убрать — любую, кроме единицы по умолчанию.
function UnitList({ settings, units, onChange }: { settings: NctSettings; units: NctUnit[]; onChange: (settings: NctSettings) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const codeOf = (name: string) => units.find((unit) => unit.name.toLowerCase() === name.toLowerCase())?.code

  // Ещё не добавленные единицы: сначала те, что начинаются с запроса, потом — содержат его; код — с начала.
  const q = query.trim().toLowerCase()
  const taken = new Set(settings.units.map((name) => name.toLowerCase()))
  const matches = units.filter((unit) => !taken.has(unit.name.toLowerCase()) && (unit.name.toLowerCase().includes(q) || unit.code.startsWith(q)))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))

  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }) }, [active])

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
        <button type="button" className="icon-button" aria-label={`Убрать «${name}»`} disabled={name === settings.measureUnit}
          title={name === settings.measureUnit ? 'Единицу по умолчанию убрать нельзя — сначала отметьте другую' : 'Убрать'}
          onClick={() => onChange({ ...settings, units: settings.units.filter((item) => item !== name) })}><CloseIcon /></button>
      </li>)}
    </ul>
    <div className="nct-unit-add">
      <label className="dir-search">
        <SearchIcon />
        <input value={query} placeholder="Добавить единицу: название или код" aria-label="Добавить единицу"
          role="combobox" aria-expanded={open} aria-controls="nct-unit-menu" aria-autocomplete="list"
          onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey}
          onChange={(event) => { setQuery(event.target.value); setActive(0); setOpen(true) }} />
      </label>
      {open && <div className="nct-unit-menu">
        {matches.length === 0 ? <p>{q ? 'Ничего не нашлось — попробуйте другое слово или код' : 'Все единицы уже добавлены'}</p>
          : <ul ref={list} id="nct-unit-menu" role="listbox" aria-label="Единицы справочника НКТ">{matches.map((unit, index) => <li key={unit.name}>
            {/* mousedown без потери фокуса: иначе список закроется раньше щелчка */}
            <button type="button" role="option" aria-selected={index === active} className={index === active ? 'active' : undefined}
              onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => add(unit)}>
              <span>{unit.name}</span><code>{unit.code}</code>
            </button>
          </li>)}</ul>}
      </div>}
    </div>
  </div>
}
