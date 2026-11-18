import { ReactNode, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button, FileButton, IconButton } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { CopyCode } from '@/shared/components/CopyCode/CopyCode'
import { EmptyRow, EmptyState, NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { CloseIcon, DownloadIcon, MoreIcon, PlusIcon, SearchIcon, TableIcon, TrashIcon } from '@/shared/components/icons'
import { Menu, MenuItem, usePopover } from '@/shared/components/Popover/Popover'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { TableMore } from '@/shared/components/TableMore/TableMore'
import { Toast } from '@/shared/components/Toast/Toast'
import '@/shared/styles/list-page.css'
import './UiPage.css'

// Витрина общих компонентов — только для разработки (/dev/ui, подключается в App при import.meta.env.DEV;
// в рабочую сборку не попадает). Все общие компоненты и классы во всех состояниях, палитра и шкала шрифта
// из токенов base.css. Правила выбора — docs/UI.md.

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <section className="card card-pad-lg dev-ui-section">
    <h2>{title}</h2>
    {note && <p className="dev-ui-note">{note}</p>}
    {children}
  </section>
}

const Row = ({ label, children }: { label: string; children: ReactNode }) =>
  <div className="dev-ui-row"><span className="dev-ui-label">{label}</span><div className="dev-ui-items">{children}</div></div>

// Токены :root из подключённых стилей: цвета (--tf-*, --xl-*) и шкала шрифта (--fs-*).
function useTokens() {
  const [tokens, setTokens] = useState<{ colors: [string, string][]; fonts: [string, string][] }>({ colors: [], fonts: [] })
  useEffect(() => {
    const names = new Set<string>()
    for (const sheet of [...document.styleSheets]) {
      let rules: CSSRuleList
      try { rules = sheet.cssRules } catch { continue }
      for (const rule of [...rules]) {
        if (rule instanceof CSSStyleRule && rule.selectorText === ':root') for (const name of [...rule.style]) if (name.startsWith('--')) names.add(name)
      }
    }
    const root = getComputedStyle(document.documentElement)
    const value = (name: string) => root.getPropertyValue(name).trim()
    const isColor = (v: string) => /^(#|rgba?\(|color-mix\()/.test(v)
    setTokens({
      colors: [...names].filter((n) => /^--(tf|xl)-/.test(n) && isColor(value(n))).map((n): [string, string] => [n, value(n)]),
      fonts: [...names].filter((n) => n.startsWith('--fs-')).map((n): [string, string] => [n, value(n)]).sort((a, b) => parseFloat(a[1]) - parseFloat(b[1])),
    })
  }, [])
  return tokens
}

export default function UiPage() {
  const tokens = useTokens()
  const confirm = useConfirm()
  const menu = usePopover()
  const [seg, setSeg] = useState('all')
  const [search, setSearch] = useState('6116')
  const [toast, setToast] = useState<'' | 'ok' | 'error' | 'undo'>('')
  const [answer, setAnswer] = useState('')

  return <main className="dev-ui">
    <h1>Компоненты TradeFlow</h1>
    <p className="dev-ui-note">Витрина общих компонентов и классов (только разработка). Как выбирать — <code>docs/UI.md</code>. Иконки — <a href="/dev/icons">/dev/icons</a>.</p>

    <Section title="Кнопки" note="Высота: sm 28 / обычная 36 / lg 40 (lg — только одиночная главная кнопка). Одна основная (зелёная) кнопка на экран.">
      <Row label="Button">
        <Button>Основная</Button>
        <Button variant="secondary">Вторичная</Button>
        <Button variant="danger">Удалить</Button>
        <Button variant="danger-solid">Исправить 3 строки</Button>
        <Button variant="link">Ссылка</Button>
        <Button icon={<PlusIcon />}>С иконкой</Button>
        <Button loading loadingText="Сохраняем…">Сохранить</Button>
        <Button disabled>Недоступна</Button>
      </Row>
      <Row label="Размеры">
        <Button size="sm" variant="secondary">sm 28</Button>
        <Button variant="secondary">md 36</Button>
        <Button size="lg">lg 40</Button>
      </Row>
      <Row label="IconButton">
        <IconButton label="Ещё действия"><MoreIcon /></IconButton>
        <IconButton label="Закрыть" tone="ghost"><CloseIcon /></IconButton>
        <IconButton label="Удалить" tone="danger"><TrashIcon /></IconButton>
        <IconButton label="Скачать" size="sm"><DownloadIcon size={14} /></IconButton>
        <IconButton label="Поиск" size="xs" tone="ghost"><SearchIcon size={14} /></IconButton>
        <IconButton label="Идёт" loading><MoreIcon /></IconButton>
        <IconButton label="Недоступна" disabled><MoreIcon /></IconButton>
      </Row>
      <Row label="FileButton">
        <FileButton onChange={() => undefined}>Загрузить файл</FileButton>
        <FileButton variant="primary" onChange={() => undefined}>Загрузить инвойс</FileButton>
        <FileButton variant="link" onChange={() => undefined}>выбрать файл</FileButton>
        <FileButton variant="icon" label="Добавить фото" onChange={() => undefined}><PlusIcon /></FileButton>
        <FileButton busy busyText="Загружаем…" onChange={() => undefined}>Загрузить</FileButton>
      </Row>
    </Section>

    <Section title="Поля" note="Поле 36px, малое .sm — 28px (только в строках таблиц). Ошибка — .field-error, «нужно заполнить» — .field-warn.">
      <Row label="Ввод"><input placeholder="Обычное" /><input defaultValue="Заполнено" /><input className="sm" placeholder=".sm 28px" /><input disabled placeholder="Недоступно" /></Row>
      <Row label="Состояния"><input className="field-error" defaultValue="Ошибка" aria-invalid /><input className="field-warn" placeholder="Нужно заполнить" /></Row>
      <Row label="select / textarea">
        <select defaultValue="b"><option value="a">Первый</option><option value="b">Второй</option></select>
        <select disabled><option>Недоступен</option></select>
        <textarea rows={2} placeholder="Многострочное" />
      </Row>
      <Row label="SearchField"><SearchField value={search} onChange={setSearch} label="Поиск" placeholder="Код или наименование" /></Row>
      <Row label="Чекбокс, радио">
        <label className="dev-ui-check"><input type="checkbox" defaultChecked /> Отмечен</label>
        <label className="dev-ui-check"><input type="checkbox" /> Не отмечен</label>
        <label className="dev-ui-check"><input type="checkbox" disabled /> Недоступен</label>
        <label className="dev-ui-check"><input type="radio" name="dev-r" defaultChecked /> Радио 1</label>
        <label className="dev-ui-check"><input type="radio" name="dev-r" /> Радио 2</label>
      </Row>
    </Section>

    <Section title="Сегменты (Segmented)" note="tablist — переключает панели; radiogroup — фильтр строк или выбор значения. Стрелки, Home, End.">
      <Segmented role="radiogroup" label="Пример" value={seg} onChange={setSeg} options={[
        { value: 'all', label: 'Все', count: 128 },
        { value: 'warn', label: 'Проверить', count: 4, countTone: 'warn' },
        { value: 'error', label: 'Ошибки', count: 2, countTone: 'error' },
        { value: 'off', label: 'Пусто', count: 0, disabled: true },
      ]} />
    </Section>

    <Section title="Статусы, метки, счётчики" note="Тон по смыслу: идёт работа — info, готово — ok, нужно действие человека — warn, ошибка — error, не начато — нейтральный. В таблицах и списках — точка, в шапке карточки или панели — бейдж.">
      <Row label=".status-dot"><span className="status-dot">Черновик</span><span className="status-dot info">Идёт</span><span className="status-dot ok">Готово</span><span className="status-dot warn">Проверить</span><span className="status-dot error">Ошибка</span></Row>
      <Row label=".badge"><span className="badge">Нейтральный</span><span className="badge info">Идёт</span><span className="badge ok">Проверено</span><span className="badge warn">Требует проверки</span><span className="badge error">Ошибка</span></Row>
      <Row label=".chip"><span className="chip">Пошлина 5%</span><span className="chip warn">Есть антидемпинг</span><span className="chip error">Запрет</span></Row>
      <Row label=".chip-button"><button type="button" className="chip-button">Фильтр</button><button type="button" className="chip-button active">Выбран</button><button type="button" className="chip-button warn">Вес не сходится · 2</button><button type="button" className="chip-button error">Нет кода · 3</button></Row>
      <Row label=".tag"><span className="tag">ИИ</span><span className="tag">USD</span><span className="tag">8471 30</span></Row>
      <Row label=".count"><span className="count">12</span><span className="count warn">4</span><span className="count error">2</span></Row>
    </Section>

    <Section title="Код ТН ВЭД" note="formatCode: 4-2-3-1, моноширинный. В таблице --fs-md/400, в карточке --fs-lg/500. CopyCode — щелчок копирует цифры без пробелов.">
      <Row label="CopyCode"><CopyCode code="6116102000" /><span className="dev-ui-code-card"><CopyCode code="8471300000" /></span></Row>
    </Section>

    <Section title="Меню, сообщения, подтверждение">
      <Row label="Menu">
        <button type="button" ref={menu.anchor} className="icon-button" aria-label="Ещё действия" aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}><MoreIcon /></button>
        <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} label="Пример меню">
          <p className="menu-label">Группа</p>
          <MenuItem>Обычный пункт</MenuItem>
          <MenuItem icon={<DownloadIcon size={16} />}>С иконкой</MenuItem>
          <MenuItem disabled>Недоступный</MenuItem>
          <hr />
          <MenuItem danger icon={<TrashIcon size={16} />}>Удалить…</MenuItem>
        </Menu>
      </Row>
      <Row label="Alert">
        <div className="dev-ui-stack">
          <Alert>Не удалось загрузить список. Обновите страницу.</Alert>
          <Alert tone="warn">Отправка выключена: нет ключа API.</Alert>
          <Alert tone="ok">Импорт завершён: 128 записей.</Alert>
          <Alert tone="info" onClose={() => undefined}>Сравнение появляется после проверки.</Alert>
        </div>
      </Row>
      <Row label="Toast">
        <Button variant="secondary" onClick={() => setToast('ok')}>«Готово» (5 с)</Button>
        <Button variant="secondary" onClick={() => setToast('error')}>Ошибка (до закрытия)</Button>
        <Button variant="secondary" onClick={() => setToast('undo')}>С «Отменить» (8 с)</Button>
        {toast === 'ok' && <Toast tone="ok" onClose={() => setToast('')}>Сохранено</Toast>}
        {toast === 'error' && <Toast onClose={() => setToast('')}>Не удалось сохранить: нет связи с сервером.</Toast>}
        {toast === 'undo' && <Toast tone="ok" action={{ label: 'Отменить', onClick: () => undefined }} onClose={() => setToast('')}>Код изменён, смета пересчитана</Toast>}
      </Row>
      <Row label="ConfirmDialog">
        <Button variant="secondary" onClick={() => void confirm({ title: 'Удалить смету «Пример»? Все строки будут удалены.', action: 'Удалить', danger: true }).then((ok) => setAnswer(ok ? 'Удалить' : 'Отмена'))}>Удаление (красная)</Button>
        <Button variant="secondary" onClick={() => void confirm({ title: 'Отправить в НКТ 10 заявок?', action: 'Отправить' }).then((ok) => setAnswer(ok ? 'Отправить' : 'Отмена'))}>Обычное</Button>
        {answer && <span className="dev-ui-note">Ответ: {answer}</span>}
      </Row>
    </Section>

    <Section title="Таблицы" note="Список (.dir-table): шапка 36, строка 40, .tall — 52. Лист (table.sheet без .dir-table): 36 / 36, ячейка 0 10px.">
      <div className="dir-table-wrap dev-ui-table">
        <table className="sheet dir-table">
          <thead><tr><th>Товар</th><th className="c-code">Код ТН ВЭД</th><th className="c-status">Статус</th><th className="c-num">Цена</th></tr></thead>
          <tbody>
            <tr><td>Перчатки трикотажные</td><td><CopyCode code="6116102000" /></td><td><span className="status-dot ok">Проверено</span></td><td className="c-num">0,90</td></tr>
            <tr><td>Корыто к тачке</td><td><CopyCode code="8716903000" /></td><td><span className="status-dot warn">Проверить</span></td><td className="c-num">12,50</td></tr>
          </tbody>
        </table>
      </div>
      <div className="dir-table-wrap dev-ui-table">
        <table className="sheet dir-table tall">
          <thead><tr><th>Товар</th><th>Модель</th></tr></thead>
          <tbody><tr><td><span>Поднос пластмассовый</span><small>справочник</small></td><td><span>3924 90 000 9</span><small>$0.36 · 15 с</small></td></tr></tbody>
        </table>
      </div>
      <div className="dir-table-wrap dev-ui-table">
        <table className="sheet dir-table"><thead><tr><th>Товар</th><th>Код</th></tr></thead><tbody><EmptyRow colSpan={2} /></tbody></table>
        <TableMore shown={50} total={1096} onMore={() => undefined} />
      </div>
      <table className="sheet dev-ui-sheet">
        <thead><tr><th>Товар</th><th>Кол-во</th><th>Брутто, кг</th></tr></thead>
        <tbody><tr><td>Корыто (кузов)</td><td>5 100</td><td>20 230,0</td></tr><tr><td>Ручной инструмент</td><td>1 224</td><td>2 040,0</td></tr></tbody>
      </table>
    </Section>

    <Section title="Карточка, пустой экран, прогресс">
      <Row label=".card">
        <div className="card dev-ui-card">0 (обёртка таблицы)</div>
        <div className="card card-pad dev-ui-card">.card-pad — 12px 16px</div>
        <div className="card card-pad-lg dev-ui-card">.card-pad-lg — 16px 20px</div>
      </Row>
      <Row label="EmptyState">
        <EmptyState icon={<SearchIcon size={20} />} title="Пусто" text={NOTHING_FOUND} action={<Button variant="secondary">Сбросить фильтр</Button>} />
        <EmptyState size="page" icon={<TableIcon size={24} />} title="Начните с новой сметы" text="Крупный вид — пустая страница целиком." action={<Button icon={<PlusIcon />}>Создать смету</Button>} />
      </Row>
      <Row label="ProgressBar">
        <div className="dev-ui-stack dev-ui-narrow">
          <ProgressBar value={30} label="30%" />
          <ProgressBar value={100} tone="ok" label="Готово" />
          <ProgressBar value={60} tone="warn" label="Внимание" />
          <ProgressBar value={20} tone="error" label="Ошибка" />
        </div>
      </Row>
      <Row label="Загрузка, «печатает»"><p className="loading-text">Загружаем…</p><span className="typing" aria-label="печатает"><i /><i /><i /></span><span className="spinner" aria-hidden="true" /><span className="pulse">Подбор…</span></Row>
    </Section>

    <Section title="Палитра" note="Токены цвета из base.css (:root). Сырые hex в стилях страниц не пишем.">
      <div className="dev-ui-palette">
        {tokens.colors.map(([name, value]) => <figure key={name}><span style={{ background: `var(${name})` }} /><figcaption><b>{name}</b><small>{value}</small></figcaption></figure>)}
      </div>
    </Section>

    <Section title="Шкала шрифта" note="Только токены --fs-*.">
      {tokens.fonts.map(([name, value]) => <p key={name} className="dev-ui-font" style={{ fontSize: `var(${name})` }}><code>{name} · {value}</code> Таможенная стоимость 4 915 199,68 KZT</p>)}
    </Section>
  </main>
}
