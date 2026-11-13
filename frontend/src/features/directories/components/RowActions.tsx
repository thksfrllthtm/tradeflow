import { ArchiveIcon, CopyIcon, EditIcon, RestoreIcon } from '@/shared/components/icons'

// Действия строки справочника. Клик по самой строке тоже открывает редактирование,
// поэтому здесь клики не всплывают до строки.
export function RowActions({ name, archived, onEdit, onCopy, onArchive, onRestore }: { name: string; archived: boolean; onEdit: () => void; onCopy: () => void; onArchive: () => void; onRestore: () => void }) {
  return <div className="dir-actions" onClick={(event) => event.stopPropagation()}>
    <button type="button" className="dir-act" onClick={onEdit} data-tooltip="Изменить" aria-label={`Изменить «${name}»`}><EditIcon size={14} /></button>
    <button type="button" className="dir-act" onClick={onCopy} data-tooltip="Создать копию" aria-label={`Копировать «${name}»`}><CopyIcon size={14} /></button>
    {archived
      ? <button type="button" className="dir-act" onClick={onRestore} data-tooltip="Вернуть из архива" aria-label={`Вернуть из архива «${name}»`}><RestoreIcon size={14} /></button>
      : <button type="button" className="dir-act danger" onClick={onArchive} data-tooltip="В архив" aria-label={`В архив «${name}»`}><ArchiveIcon size={14} /></button>}
  </div>
}
