import { SVGProps } from 'react'

// Набор иконок TradeFlow (утверждённый стандарт, лист «4 · Иконки»).
// Сетка: viewBox "0 0 16 16". Только контур: fill="none", stroke="currentColor", концы и углы скруглены.
// Толщина линии на экране всегда 1.5px: strokeWidth = 1.5 * 16 / size.
// Размеры: 14 (малые кнопки, текст), 16 (по умолчанию), 20 (плитки), 24 (пустые экраны).
// Каждая иконка — один <path>. Точки — отрезок нулевой длины (v.01). Размер задаётся пропом size, не CSS:
// иначе толщина линии разойдётся с расчётной.

export const iconPaths = {
  Search: 'M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 0 0 0-9zM10.5 10.5l3 3', // Поиск
  Close: 'M4 4l8 8M12 4l-8 8', // Закрыть
  Check: 'M3.5 8.5l3 3 6-7', // Готово
  ChevronDown: 'M4 6l4 4 4-4', // Раскрыть
  ChevronUp: 'M4 10l4-4 4 4', // Свернуть
  ChevronLeft: 'M10 3.5L5.5 8l4.5 4.5', // Назад
  ChevronRight: 'M6 3.5L10.5 8 6 12.5', // Вперёд
  Plus: 'M8 3.5v9M3.5 8h9', // Добавить
  Info: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 7.5v3.5M8 5v.01', // Пояснение
  Alert: 'M8 2.5l6 10.5H2zM8 6.5v3M8 11.5v.01', // Внимание
  More: 'M3.5 8v.01M8 8v.01M12.5 8v.01', // Ещё
  ArrowUp: 'M8 13V3M3.5 7.5L8 3l4.5 4.5', // Отправить
  ArrowDown: 'M8 3v10M3.5 8.5L8 13l4.5-4.5', // Следующая
  ArrowRight: 'M3 8h10M8.5 3.5L13 8l-4.5 4.5', // Дальше
  ArrowLeft: 'M13 8H3M7.5 3.5L3 8l4.5 4.5', // Вернуться
  Download: 'M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10', // Скачать
  Upload: 'M8 10.5v-8M4.5 6L8 2.5 11.5 6M3 13.5h10', // Загрузить
  External: 'M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5', // Внешняя ссылка
  Copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7', // Копировать
  Edit: 'M3 13l.7-2.8L10.5 3.4l2.1 2.1-6.8 6.8z', // Изменить
  Trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5', // Удалить
  Sparkle: 'M8 2l1.4 4.6L14 8l-4.6 1.4L8 14l-1.4-4.6L2 8l4.6-1.4z', // ИИ
  Paperclip: 'M13 7.5l-5.2 5.2a3.2 3.2 0 0 1-4.5-4.5l5.4-5.4a2.1 2.1 0 0 1 3 3L6.4 11a1 1 0 0 1-1.5-1.5l4.9-4.9', // Вложение
  Stop: 'M4.5 4.5h7v7h-7z', // Остановить
  Person: 'M8 2.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5zM3 13.5a5 5 0 0 1 10 0', // Сотрудник
  Book: 'M3 3h4a1.5 1.5 0 0 1 1 .5 1.5 1.5 0 0 1 1-.5h4v9.5H9a1.5 1.5 0 0 0-1 .5 1.5 1.5 0 0 0-1-.5H3zM8 3.5V13', // Справочник
  Table: 'M2.5 3h11v10h-11zM2.5 6.5h11M6.5 6.5V13', // Смета
  Image: 'M2.5 3h11v10h-11zM5.5 5.5v.01M13.5 10l-3-3-6 6', // Фото
  Camera: 'M2.5 5H5l1-1.5h4L11 5h2.5v7.5h-11zM8 7a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', // С фото
  Menu: 'M3 4.5h10M3 8h10M3 11.5h10', // Список
  Bookmark: 'M4.5 2.5h7v11L8 11l-3.5 2.5z', // В базу решений
  Star: 'M8 2.5l1.7 3.5 3.8.5-2.8 2.7.7 3.8L8 11.2 4.6 13l.7-3.8L2.5 6.5l3.8-.5z', // Главное фото
  Swap: 'M3 5.5h10M10.5 3L13 5.5 10.5 8M13 10.5H3M5.5 8L3 10.5 5.5 13', // Перенести
  Archive: 'M2.5 3h11v3h-11zM3.5 6v7h9V6M6.5 9h3', // В архив
  Restore: 'M3 8a5 5 0 1 0 1.5-3.5M3 3v2.5h2.5', // Вернуть
  Calculator: 'M4 2.5h8v11H4zM6 5h4M6 8v.01M8 8v.01M10 8v.01M6 10.5v.01M8 10.5v.01M10 10.5v.01', // Расчёт

  // Дорисовано в том же стиле (шаг 5): нет в утверждённом наборе, но нужно по плану.
  Share: 'M11.5 2.5a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 0 0 0-3.5zM4.5 6.25a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 0 0 0-3.5zM11.5 10a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 0 0 0-3.5zM6 7.2l4-2.2M6 8.8l4 2.2', // Поделиться
  BookmarkPlus: 'M4.5 2.5h7v11L8 11l-3.5 2.5zM8 4.5v4M6 6.5h4', // Сохранить в базу решений
  BookmarkCheck: 'M4.5 2.5h7v11L8 11l-3.5 2.5zM6 6.6l1.5 1.5 2.5-2.7', // Уже в базе решений
  // Значки состояния строки — ставятся в цветной круг 16px размером 12; форма отличается, не только цвет.
  StateError: 'M8 4v5M8 11.5v.01', // Ошибка: «!»
  StateWarn: 'M6 6a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.3v.3M8 11.5v.01', // Проверить: «?»
  StateOff: 'M5 8h6', // Исключена: «–»
  StateTodo: 'M8 6.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3z', // Не указана цена: «•»
  Shield: 'M8 2.5l5 1.8v3.6c0 2.9-2.1 5-5 6.1-2.9-1.1-5-3.2-5-6.1V4.3zM6 8l1.5 1.5 2.7-2.8', // Проверка ТРОИС
  Document: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3M6 8.5h4M6 11h4', // Документы для ввоза
  Save: 'M2.5 2.5h8.5l2.5 2.5v8.5h-11zM5 2.5v3h5v-3M5 13.5v-4h6v4', // Сохранить (дискета)
  Undo: 'M6 3.5L3 6.5l3 3M3 6.5h6.5a3.5 3.5 0 0 1 0 7H7', // Отменить правку
  Redo: 'M10 3.5l3 3-3 3M13 6.5H6.5a3.5 3.5 0 0 0 0 7H9', // Вернуть правку
  Filter: 'M2.5 3.5h11L9.5 8.5v4l-3 1.5V8.5z', // Фильтр столбца
  Clock: 'M8 2.25a5.75 5.75 0 1 0 0 11.5a5.75 5.75 0 0 0 0-11.5zM8 4.75V8l2.25 1.5', // Ждёт ответа: передача ждёт приёмки
  AlertCircle: 'M8 2a6 6 0 1 0 0 12a6 6 0 0 0 0-12zM8 4.75v3.75M8 11v.25', // Ошибка: кружок с «!» (отказ, неверный шаг)
  Excel: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3M6.25 8l3.5 3.5M9.75 8l-3.5 3.5', // Скачать Excel: лист с «X»
  Truck: 'M3 11.5H1.5v-8h8v8M6 11.5h4M13 11.5h1.5V9l-2-2.5h-3M4.5 10a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3zM11.5 10a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3z', // Отправить логистике
  Box: 'M8 1.8l5.5 3v6.4L8 14.2l-5.5-3V4.8zM2.5 4.8L8 8l5.5-3.2M8 8v6.2', // Ещё не отправлено: коробка
  Barcode: 'M2 5V2.5h2.5M11.5 2.5H14V5M14 11v2.5h-2.5M4.5 13.5H2V11M5.5 5.5v5M8 5.5v5M10.5 5.5v5', // Нанести коды: штрихкод в рамке сканера
  BarcodeCheck: 'M2 5V2.5h2.5M11.5 2.5H14V5M14 11v2.5h-2.5M4.5 13.5H2V11M5 8.25l2 2 4-4.5', // Коды нанесены: рамка сканера с галочкой
  Ban: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM3.75 3.75l8.5 8.5', // Отклонить: перечёркнутый круг (крестик — «Отмена»)
  Cycle: 'M13 2.5V6H9.5M3.3 6.3a5 5 0 0 1 8.2-1.9L13 6M3 13.5V10H6.5M12.7 9.7a5 5 0 0 1-8.2 1.9L3 10', // Ввести в оборот: две стрелки по кругу
  Play: 'M5.5 3.5v9l7-4.5z', // Взять в работу: треугольник «пуск»
  Bell: 'M4.5 7a3.5 3.5 0 0 1 7 0c0 2.8 1.25 3.75 1.25 4.5h-9.5C3.25 10.75 4.5 9.8 4.5 7zM6.75 13.5h2.5M8 3.5v-1', // Уведомления: колокольчик
  Snowflake: 'M8 2.5V13.5M12.76 5.25L3.24 10.75M12.76 10.75L3.24 5.25M6.6 2.9L8 4.2L9.4 2.9M11.72 4.24L11.29 6.1L13.12 6.66M13.12 9.34L11.29 9.9L11.72 11.76M9.4 13.1L8 11.8L6.6 13.1M4.28 11.76L4.71 9.9L2.88 9.34M2.88 6.66L4.71 6.1L4.28 4.24', // Снег: включить/выключить
} as const

export type IconName = keyof typeof iconPaths
export type IconProps = Omit<SVGProps<SVGSVGElement>, 'children' | 'strokeWidth' | 'name'> & { size?: number }

// Одна иконка по имени — для мест, где имя приходит данными (словари, витрина).
// Класс .icon (base.css): иконка не сжимается во flex — иначе размер на экране и толщина линии разойдутся с расчётом.
export function Icon({ name, size = 16, className, ...rest }: IconProps & { name: IconName }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={(1.5 * 16) / size}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest} className={className ? `icon ${className}` : 'icon'}><path d={iconPaths[name]} /></svg>
}

const make = (name: IconName) => {
  const Component = (props: IconProps) => <Icon name={name} {...props} />
  Component.displayName = `${name}Icon`
  return Component
}

export const SearchIcon = make('Search')
export const CloseIcon = make('Close')
export const CheckIcon = make('Check')
export const ChevronDownIcon = make('ChevronDown')
export const ChevronUpIcon = make('ChevronUp')
export const ChevronLeftIcon = make('ChevronLeft')
export const ChevronRightIcon = make('ChevronRight')
export const PlusIcon = make('Plus')
export const InfoIcon = make('Info')
export const AlertIcon = make('Alert')
export const MoreIcon = make('More')
export const ArrowUpIcon = make('ArrowUp')
export const ArrowDownIcon = make('ArrowDown')
export const ArrowRightIcon = make('ArrowRight')
export const ArrowLeftIcon = make('ArrowLeft')
export const DownloadIcon = make('Download')
export const UploadIcon = make('Upload')
export const ExternalIcon = make('External')
export const CopyIcon = make('Copy')
export const EditIcon = make('Edit')
export const TrashIcon = make('Trash')
export const SparkleIcon = make('Sparkle')
export const PaperclipIcon = make('Paperclip')
export const StopIcon = make('Stop')
export const PersonIcon = make('Person')
export const BookIcon = make('Book')
export const TableIcon = make('Table')
export const ImageIcon = make('Image')
export const CameraIcon = make('Camera')
export const MenuIcon = make('Menu')
export const BookmarkIcon = make('Bookmark')
export const StarIcon = make('Star')
export const SwapIcon = make('Swap')
export const ArchiveIcon = make('Archive')
export const RestoreIcon = make('Restore')
export const CalculatorIcon = make('Calculator')
export const ShareIcon = make('Share')
export const BookmarkPlusIcon = make('BookmarkPlus')
export const BookmarkCheckIcon = make('BookmarkCheck')
export const StateErrorIcon = make('StateError')
export const StateWarnIcon = make('StateWarn')
export const StateOffIcon = make('StateOff')
export const StateTodoIcon = make('StateTodo')
export const ShieldIcon = make('Shield')
export const DocumentIcon = make('Document')
export const SaveIcon = make('Save')
export const UndoIcon = make('Undo')
export const RedoIcon = make('Redo')
export const FilterIcon = make('Filter')
export const ClockIcon = make('Clock')
export const BellIcon = make('Bell')
export const SnowflakeIcon = make('Snowflake')
export const AlertCircleIcon = make('AlertCircle')
export const ExcelIcon = make('Excel')
export const TruckIcon = make('Truck')
export const BoxIcon = make('Box')
export const BarcodeIcon = make('Barcode')
export const BarcodeCheckIcon = make('BarcodeCheck')
export const BanIcon = make('Ban')
export const CycleIcon = make('Cycle')
export const PlayIcon = make('Play')

// Значки для разметки, собранной строкой (листы jspreadsheet): тот же рисунок и та же толщина.
export function iconMarkup(name: IconName, size = 16) {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${(1.5 * 16) / size}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${iconPaths[name]}"/></svg>`
}
