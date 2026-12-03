// Робот m-ark: заполняет на m-ark.asia три колонки, которые не принимают вставку (документ соответствия,
// производитель, размер/категория/ТН ВЭД/GPC), через API m-ark.asia. Запускается закладкой на странице заказов.
// Делает только PATCH этих трёх полей у черновиков: ничего не создаёт, не удаляет и не отправляет.
(() => {
  const API = 'https://api.m-ark.asia'
  const PAGE = 50
  const PARALLEL = 4
  const NOT_ROBOT = 'Это не данные для робота: на нашем сайте нажмите «Скопировать для робота»'
  const NO_LOGIN = 'Откройте m-ark.asia и войдите'
  const EXPIRED = 'Вход в m-ark.asia истёк: обновите страницу (F5) и запустите робота снова'

  // Артикул и цвет: без учёта регистра, ё = е, лишние пробелы не важны.
  const normalizeKey = (text) => String(text ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')
  // Метка размера: без пробелов, «40/41» и «40–41» = «40-41».
  const normalizeSize = (size) => String(size ?? '').replace(/\s+/g, '').replace(/[/–]/g, '-')
  const sizesKey = (sizes) => [...new Set(sizes.map(normalizeSize))].sort().join('|')
  const rowKey = (article, color, sizes) => `${normalizeKey(article)}\n${normalizeKey(color)}\n${sizesKey(sizes)}`
  const draftSizes = (draft) => (draft.sizes || []).map((item) => item.size)

  const groupBy = (items, key) => {
    const map = new Map()
    for (const item of items) map.set(key(item), [...(map.get(key(item)) || []), item])
    return map
  }

  // Пара «наша строка — черновик» только когда обе стороны однозначны; иначе обе пропускаются с причиной.
  function matchRows(rows, drafts) {
    const draftsByKey = groupBy(drafts, (draft) => rowKey(draft.article, draft.color, draftSizes(draft)))
    const rowsByKey = groupBy(rows, (row) => rowKey(row.article, row.color, row.sizes || []))
    const pairs = []
    const skipped = []
    for (const row of rows) {
      const key = rowKey(row.article, row.color, row.sizes || [])
      const found = draftsByKey.get(key) || []
      const twins = rowsByKey.get(key)
      if (found.length === 0) skipped.push({ row, reason: 'Не найден черновик с таким артикулом, цветом и размерами' })
      else if (found.length > 1) skipped.push({ row, reason: `Несколько совпадений: на m-ark ${found.length} черновика с таким артикулом, цветом и размерами` })
      else if (twins.length > 1) skipped.push({ row, reason: `Несколько совпадений: строки ${twins.map((twin) => twin.sourceRow).join(', ')} файла подходят к одному черновику` })
      else pairs.push({ row, draft: found[0] })
    }
    return { pairs, skipped }
  }

  // Тело PATCH: только поля, которые есть в наших данных и (без перезаписи) пусты в черновике.
  function buildPatch(row, draft, overwrite) {
    const body = {}
    const doc = row.conformityDoc
    if (doc && doc.number && (overwrite || !(draft.conformityDoc && draft.conformityDoc.number))) {
      body.conformityDoc = { number: doc.number }
      if (doc.issuedAt) body.conformityDoc.issuedAt = doc.issuedAt
      if (doc.expiresAt) body.conformityDoc.expiresAt = doc.expiresAt
    }
    const maker = row.manufacturer
    if (maker && maker.name && (overwrite || !(draft.manufacturer && draft.manufacturer.name))) {
      body.manufacturer = { name: maker.name }
      if (maker.taxId) body.manufacturer.taxId = maker.taxId
      if (maker.address) body.manufacturer.address = maker.address
    }
    const classes = row.sizeClassification
    if (classes && classes.length && (overwrite || !(draft.sizeClassification || []).some((item) => item.tnved))) {
      // Размер в теле — как он записан в черновике m-ark.
      const list = []
      for (const item of classes) {
        const size = draftSizes(draft).find((value) => normalizeSize(value) === normalizeSize(item.size))
        if (size !== undefined) list.push({ size, category: item.category, tnved: item.tnved, gpc: item.gpc })
      }
      if (list.length) body.sizeClassification = list
    }
    return body
  }

  function parseInput(text) {
    let data
    try { data = JSON.parse(text) } catch { data = null }
    if (!data || data.etlMarkRobot !== 1 || !Array.isArray(data.rows)) throw new Error(NOT_ROBOT)
    return data
  }

  const FIELDS = { conformityDoc: 'документ', manufacturer: 'производитель', sizeClassification: 'размеры и коды' }

  class Stop extends Error {}

  function client() {
    const token = localStorage.getItem('accessToken')
    const companyId = localStorage.getItem('currentCompanyId')
    if (!token || !companyId) throw new Error(NO_LOGIN)
    return async (method, path, query, body) => {
      const url = `${API}${path}?${new URLSearchParams({ ...query, companyId })}`
      const headers = { Authorization: `Bearer ${token}` }
      if (body) headers['Content-Type'] = 'application/json'
      const response = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined })
      if (response.status === 401) throw new Stop(EXPIRED)
      if (!response.ok) throw new Error(`m-ark ответил ${response.status}: ${(await response.text().catch(() => '')).slice(0, 200)}`)
      return response.json()
    }
  }

  async function loadDrafts(api) {
    const drafts = []
    for (;;) {
      const page = await api('GET', '/v2/orders', { sheetStatus: 'DRAFT', skip: String(drafts.length), limit: String(PAGE) })
      const data = page.data || []
      drafts.push(...data)
      if (data.length === 0 || drafts.length >= (page.total || 0)) return drafts
    }
  }

  // Весь цикл: разбор вставки, черновики, сопоставление, PATCH-и по 4 параллельно. Итог — списки строк с причинами.
  async function run(text, { overwrite = false, onProgress = () => {} } = {}) {
    const input = parseInput(text)
    const api = client()
    const drafts = await loadDrafts(api)
    const { pairs, skipped } = matchRows(input.rows, drafts)
    const entry = (row, reason) => ({ article: row.article, color: row.color, reason })
    const summary = {
      filled: [], already: [], errors: [], stopped: '',
      skipped: skipped.map(({ row, reason }) => entry(row, reason)),
      problems: input.rows.filter((row) => row.problems && row.problems.length).map((row) => entry(row, row.problems.join('; '))),
    }
    const jobs = []
    for (const { row, draft } of pairs) {
      if (draft.sheetStatus !== 'DRAFT' || !draft.editable) { summary.skipped.push(entry(row, 'Строка на m-ark не черновик или недоступна для правки')); continue }
      const body = buildPatch(row, draft, overwrite)
      if (Object.keys(body).length === 0) summary.already.push(entry(row, 'уже заполнено'))
      else jobs.push({ row, draft, body })
    }
    let done = 0
    onProgress(done, jobs.length)
    let next = 0
    const lane = async () => {
      while (next < jobs.length && !summary.stopped) {
        const job = jobs[next++]
        try {
          await api('PATCH', `/v2/orders/${job.draft.id}`, {}, job.body)
          summary.filled.push(entry(job.row, Object.keys(job.body).map((key) => FIELDS[key]).join(', ')))
          onProgress(++done, jobs.length)
        } catch (error) {
          if (error instanceof Stop) summary.stopped = error.message
          else summary.errors.push(entry(job.row, error.message))
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, lane))
    return summary
  }

  function formatSummary(summary) {
    const lines = []
    if (summary.stopped) lines.push(summary.stopped, '')
    const block = (title, list, withReason = true) => {
      if (!list.length) return
      lines.push(`${title}: ${list.length}`)
      for (const item of list) lines.push(`  ${item.article} / ${item.color}${withReason ? ` — ${item.reason}` : ''}`)
    }
    block('Заполнено', summary.filled)
    block('Уже было заполнено', summary.already, false)
    block('Пропущено', summary.skipped)
    block('Пропущенные части (нет данных на нашем сайте)', summary.problems)
    block('Ошибки сервера', summary.errors)
    return lines.join('\n') || 'Нет строк для заполнения'
  }

  const HOST_ID = 'etl-mark-robot'
  function open() {
    const existing = document.getElementById(HOST_ID)
    if (existing) { existing.style.display = ''; return existing }
    const host = document.createElement('div')
    host.id = HOST_ID
    host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483000;'
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>
      .box { width: 380px; max-height: calc(100vh - 32px); overflow: auto; box-sizing: border-box; padding: 14px; background: #fff; color: #1f2937;
        border: 1px solid #d1d5db; border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.2); font: 14px/1.4 system-ui, sans-serif; }
      .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-weight: 600; }
      textarea { width: 100%; height: 90px; box-sizing: border-box; font: 12px monospace; }
      label { display: flex; gap: 6px; align-items: center; margin: 8px 0; }
      button { font: inherit; cursor: pointer; }
      .close { border: 0; background: none; font-size: 18px; line-height: 1; }
      .status { margin-top: 8px; }
      pre { white-space: pre-wrap; margin: 8px 0 0; font: 12px/1.4 system-ui, sans-serif; }
    </style>
    <div class="box" role="dialog" aria-label="Робот m-ark">
      <div class="head"><span>Робот m-ark</span><button type="button" class="close" aria-label="Закрыть">×</button></div>
      <div>Нажмите Ctrl+V, чтобы вставить данные из нашего сайта</div>
      <textarea aria-label="Данные для робота"></textarea>
      <label><input type="checkbox" class="overwrite">Перезаписывать уже заполненные</label>
      <button type="button" class="fill">Заполнить</button>
      <div class="status" role="status"></div>
      <pre class="result"></pre>
      <button type="button" class="copy" hidden>Скопировать итог</button>
    </div>`
    const $ = (selector) => root.querySelector(selector)
    $('.close').addEventListener('click', () => host.remove())
    $('.copy').addEventListener('click', () => void navigator.clipboard.writeText($('.result').textContent))
    $('.fill').addEventListener('click', async () => {
      $('.fill').disabled = true
      $('.copy').hidden = true
      $('.result').textContent = ''
      $('.status').textContent = 'Загружаем черновики…'
      try {
        const summary = await run($('textarea').value, {
          overwrite: $('.overwrite').checked,
          onProgress: (done, total) => { $('.status').textContent = `Заполнено ${done} из ${total}` },
        })
        $('.result').textContent = formatSummary(summary)
        $('.copy').hidden = false
      } catch (error) {
        $('.status').textContent = error.message
      } finally {
        $('.fill').disabled = false
      }
    })
    document.body.appendChild(host)
    $('textarea').focus()
    return host
  }

  window.EtlMarkRobot = { normalizeKey, normalizeSize, matchRows, buildPatch, parseInput, run, formatSummary, open }
  if (!window.__etlMarkRobotNoAutoOpen) open()
})()
