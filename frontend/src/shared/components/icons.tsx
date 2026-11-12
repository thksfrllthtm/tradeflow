// Маленькие иконки для таблиц справочников (16×16, цвет — currentColor).
const base = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }

export const SearchIcon = () => <svg {...base}><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
export const EditIcon = () => <svg {...base}><path d="M10.5 2.5 13.5 5.5 6 13H3v-3z" /></svg>
export const CopyIcon = () => <svg {...base}><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></svg>
export const ArchiveIcon = () => <svg {...base}><rect x="2" y="3" width="12" height="3" rx="1" /><path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3" /></svg>
export const RestoreIcon = () => <svg {...base}><path d="M3 8a5 5 0 1 0 1.5-3.5M3 2.5v2.5h2.5" /></svg>
export const CloseIcon = () => <svg {...base}><path d="m4 4 8 8M12 4l-8 8" /></svg>
export const CheckIcon = () => <svg {...base}><path d="m3.5 8.5 3 3 6-7" /></svg>
export const ChevronLeftIcon = () => <svg {...base}><path d="m10 3.5-4.5 4.5 4.5 4.5" /></svg>
export const ChevronRightIcon = () => <svg {...base}><path d="m6 3.5 4.5 4.5-4.5 4.5" /></svg>
export const UploadIcon = () => <svg {...base}><path d="M8 10.5V2.5M5 5.5l3-3 3 3M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" /></svg>
export const AlertIcon = () => <svg {...base}><path d="M8 2 14.5 13.5h-13z" /><path d="M8 6.5v3M8 11.5v.01" /></svg>
export const ExternalIcon = () => <svg {...base}><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" /></svg>
export const DownloadIcon = () => <svg {...base}><path d="M8 2.5v8M5 7.5l3 3 3-3M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" /></svg>
export const TrashIcon = () => <svg {...base}><path d="M2.5 4.5h11M6.5 4.5V3a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1.5M4 4.5l.6 8.1a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9L12 4.5M6.75 7v4M9.25 7v4" /></svg>
