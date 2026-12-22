import { useEffect, useMemo, useState } from 'react'
import { goodsEstimatesApi } from './goodsEstimatesApi'
import { GoodsEstimateInput, GoodsEstimateSummary } from '@/shared/types/goods'
import { isAdmin, User } from '@/shared/types/user'
import { Link } from '@/shared/router/Link'
import { GoodsCalculator } from './calculator/GoodsCalculator'
import { estimateName, estimateSubtitle, estimateTitle, hasOwnName } from '@/shared/lib/estimateTitle'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuDate, todayIso } from '@/shared/lib/dates'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { TableIcon, PlusIcon, SaveIcon } from '@/shared/components/icons'
import { Alert } from '@/shared/components/Alert/Alert'
import { EmptyState } from '@/shared/components/EmptyState/EmptyState'
import { Toast } from '@/shared/components/Toast/Toast'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { Popover, usePopover } from '@/shared/components/Popover/Popover'
import { navigate, paths } from '@/shared/router/router'
import { EstimateNameDialog } from './components/EstimateNameDialog/EstimateNameDialog'
import { EstimatesSidebar } from './components/EstimatesSidebar/EstimatesSidebar'
import './GoodsEstimatesPage.css'

// estimateId — номер сметы из адреса /estimates/goods/:id (null — адрес без номера: начальный
// экран, смета создаётся кнопкой на нём).
type Props = { user: User; estimateId: number | null; onLogout: () => void }
type NameRequest = { fileName: string; action: string; resolve: (named: boolean) => void }

export function GoodsEstimatesPage({ user, estimateId, onLogout }: Props) {
  const fresh = estimateId === null
  const [estimates, setEstimates] = useState<GoodsEstimateSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [savingMeta, setSavingMeta] = useState(false)
  // Список смет не загрузился — сообщение в странице; ошибка действия (создать, сохранить, удалить) — тост.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const confirm = useConfirm()
  const editor = usePopover()
  // Смета сотрудника, открытая администратором по ссылке со страницы «Сотрудники»: в его
  // списке её нет, но открыть, изменить и пересчитать её он может.
  const [foreign, setForeign] = useState<GoodsEstimateSummary | null>(null)
  const [foreignFailed, setForeignFailed] = useState<number | null>(null)
  const selected = useMemo(() => estimates.find((estimate) => estimate.id === estimateId) ?? (foreign?.id === estimateId ? foreign : null), [estimates, estimateId, foreign])
  const [meta, setMeta] = useState<GoodsEstimateInput>({ name: '', client: '', assessmentDate: todayIso() })

  useEffect(() => {
    let active = true
    void goodsEstimatesApi.list().then((items) => {
      if (!active) return
      setEstimates(items)
    }).catch((reason) => {
      if (active) setLoadError(errorMessage(reason))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [])

  // Номер удалённой/недоступной сметы — на начальный экран. Администратор сначала пробует
  // открыть смету сотрудника по номеру.
  useEffect(() => {
    if (loading || selected || estimateId === null) return
    if (isAdmin(user) && foreignFailed !== estimateId) {
      let active = true
      goodsEstimatesApi.get(estimateId)
        .then((estimate) => { if (active) setForeign({ id: estimate.id, name: estimate.name, client: estimate.client, assessmentDate: estimate.assessmentDate, status: estimate.status, createdAt: estimate.createdAt, updatedAt: estimate.updatedAt, ownerId: estimate.ownerId, ownerName: estimate.ownerName }) })
        .catch(() => { if (active) setForeignFailed(estimateId) })
      return () => { active = false }
    }
    navigate(paths.goods(), { replace: true })
  }, [loading, selected, estimateId, user, foreignFailed])
  const employeeEstimate = selected !== null && selected === foreign && foreign.ownerId !== undefined && foreign.ownerId !== user.id

  useEffect(() => {
    if (!selected) return
    // Стандартное название в поле не показываем: пустое поле — смета называется по клиенту или номеру.
    setMeta({ name: hasOwnName(selected.name) ? estimateTitle(selected.name) : '', client: selected.client, assessmentDate: selected.assessmentDate })
  }, [selected])

  // Окно «Название сметы» открыто и ждёт ответа. Ушли на другую смету или со страницы — ответ «нет».
  const [nameRequest, setNameRequest] = useState<NameRequest | null>(null)
  function answerName(request: NameRequest, named: boolean) {
    request.resolve(named)
    setNameRequest((current) => current === request ? null : current)
  }
  useEffect(() => nameRequest ? () => answerName(nameRequest, false) : undefined, [nameRequest, estimateId])

  // Своё название обязательно до загрузки файла и до проверки строк: нет — спрашиваем в окне.
  function ensureName(fileName: string, action: string) {
    if (!selected || hasOwnName(selected.name)) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => setNameRequest({ fileName, action, resolve }))
  }

  async function create() {
    setError('')
    try {
      const estimate = await goodsEstimatesApi.createToday()
      // Сервер мог взять заново пустую смету и удалить другие пустые — список перечитываем.
      setEstimates(await goodsEstimatesApi.list().catch(() => [estimate, ...estimates.filter((item) => item.id !== estimate.id)]))
      navigate(paths.goods(estimate.id), { replace: fresh })
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  async function updateEstimate(id: number, input: GoodsEstimateInput) {
    const saved = await goodsEstimatesApi.update(id, input)
    setEstimates((current) => current.map((item) => item.id === saved.id ? saved : item))
    setForeign((current) => current?.id === saved.id ? { ...current, ...saved, ownerId: current.ownerId, ownerName: current.ownerName } : current)
  }

  async function saveMeta() {
    if (!selected || savingMeta) return false
    if (hasOwnName(selected.name) && !hasOwnName(meta.name)) { setError('Введите название сметы'); return false }
    setSavingMeta(true); setError('')
    try {
      const normalizedMeta = { ...meta, name: meta.name.trim() ? estimateTitle(meta.name) : 'Смета товаров' }
      await updateEstimate(selected.id, normalizedMeta)
      return true
    } catch (reason) {
      setError(errorMessage(reason))
      return false
    } finally {
      setSavingMeta(false)
    }
  }

  async function remove(estimate: GoodsEstimateSummary) {
    if (!(await confirm({ title: `Удалить смету «${estimateName(estimate)}»? Все строки и результат будут удалены.`, action: 'Удалить', danger: true }))) return
    try {
      await goodsEstimatesApi.remove(estimate.id)
      const remaining = estimates.filter((item) => item.id !== estimate.id)
      setEstimates(remaining)
      if (estimateId === estimate.id) navigate(paths.goods(remaining[0]?.id), { replace: true })
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  function onEstimateSaved(saved: GoodsEstimateSummary) {
    setForeign((current) => current?.id === saved.id ? { ...current, name: saved.name, client: saved.client, assessmentDate: saved.assessmentDate, status: saved.status, updatedAt: saved.updatedAt } : current)
    setEstimates((current) => current.map((item) => item.id === saved.id ? {
      id: saved.id,
      name: saved.name,
      client: saved.client,
      assessmentDate: saved.assessmentDate,
      status: saved.status,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    } : item))
  }

  return <main className="app-shell goods-estimates-app">
    <AppHeader user={user} section="estimates" onLogout={onLogout} />
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
    <div className="estimates-workspace">
      <EstimatesSidebar title="Сметы товаров" estimates={estimates} selectedId={selected?.id ?? null} docked={!selected && !loading && estimates.length === 0} loading={loading} nameOf={estimateName} hrefOf={paths.goods} onCreate={() => void create()} onRemove={(estimate) => void remove(estimate)} />
      <section className="estimates-content">
        {loadError && <Alert className="estimates-load-error" onClose={() => setLoadError('')}>{loadError}</Alert>}
        {selected ? <GoodsCalculator
          key={selected.id}
          estimateId={selected.id}
          onEstimateSaved={onEstimateSaved}
          ensureName={ensureName}
          exportName={[estimateTitle(selected.name), selected.client].filter(Boolean).join(' — ')}
          headerSlot={<div className="estimate-bar-meta">
            <h1 title={estimateName(selected)}>{estimateName(selected)}</h1>
            {/* Дата уже в названии — под ним не повторяется. */}
            <span className="estimate-bar-sub">{estimateName(selected).includes(formatRuDate(selected.assessmentDate)) ? '' : <><time dateTime={selected.assessmentDate.slice(0, 10)}>{formatRuDate(selected.assessmentDate)}</time> · </>}{selected.client.trim() ? estimateSubtitle(selected) : 'Клиент не указан'} ·</span>
            {employeeEstimate && <span className="badge warn estimate-owner" title="Изменения и расчёт сохраняются в смете сотрудника">Смета сотрудника: {foreign?.ownerName || 'сотрудник'} · <Link href={paths.employees}>к сотрудникам</Link></span>}
            <button type="button" ref={editor.anchor} className="button-link estimate-bar-editor" onClick={editor.toggle} aria-haspopup="dialog" aria-expanded={editor.open}>{selected.client ? 'Изменить' : 'Указать'}</button>
            <Popover anchor={editor.anchor} open={editor.open} onClose={editor.close} width={Math.min(640, window.innerWidth - 48)} role="dialog" label="Название, клиент и дата сметы"><div className="estimate-bar-fields"><label>Название<input value={meta.name} onChange={(event) => setMeta((current) => ({ ...current, name: event.target.value }))} maxLength={200} placeholder="По клиенту или номеру" /></label><label>Клиент<input value={meta.client} onChange={(event) => setMeta((current) => ({ ...current, client: event.target.value }))} maxLength={200} placeholder="Необязательно" /></label><label>Дата<input type="date" value={meta.assessmentDate} onChange={(event) => setMeta((current) => ({ ...current, assessmentDate: event.target.value }))} /></label><Button variant="secondary" onClick={() => { void saveMeta().then((saved) => { if (saved) editor.close() }) }} loading={savingMeta} loadingText="Сохраняем…" icon={<SaveIcon />}>Сохранить</Button></div></Popover>
          </div>}
        /> : !loading && fresh && <div className="estimates-empty">
          {/* Как карточки этапов сметы: заголовок, три шага (как в шапке сметы) и зелёная кнопка. */}
          <EmptyState size="page" className="es-empty-card" icon={<TableIcon size={24} />} title="Начните с новой сметы"
            text="Загрузите инвойс в Excel, проверьте строки и получите расчёт растаможки. Все сметы сохраняются в списке слева."
            action={<button type="button" className="lg with-icon" onClick={() => void create()}><PlusIcon />Создать смету</button>}>
            <ol className="es-empty-steps" aria-label="Этапы сметы">
              <li><b>1</b><span>Файл<small>Excel поставщика</small></span></li>
              <li><b>2</b><span>Проверка строк<small>коды, количество, вес</small></span></li>
              <li><b>3</b><span>Результат<small>пошлина, НДС, к оплате</small></span></li>
            </ol>
          </EmptyState>
        </div>}
      </section>
    </div>
    {nameRequest && selected && <EstimateNameDialog fileName={nameRequest.fileName} action={nameRequest.action} onAnswer={(named) => answerName(nameRequest, named)}
      onSave={(name) => updateEstimate(selected.id, { name: estimateTitle(name), client: selected.client, assessmentDate: selected.assessmentDate })} />}
  </main>
}
