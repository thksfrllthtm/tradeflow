// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GoodsCalculationResult } from '@/shared/types/goods'
import { RowPanel } from './RowPanel'

// В jsdom нет matchMedia: панель — колонка рядом с таблицей (широкий экран).
vi.mock('@/shared/hooks/useMediaQuery', () => ({ useMediaQuery: () => false }))

const CHECK_NOTE = 'Проверка ИИ: было 51,92, ИИ поставил 14,83 — такие товары стоят дешевле'
const item = { code: '9503007000', name: 'Игрушка', pairs: '20', pricePerPair: '14.83', status: 'calculated', excluded: false } as unknown as GoodsCalculationResult['items'][number]

function panel(props: { aiNote?: string; onRejectCheck?: () => void; loading?: boolean }) {
  return render(<RowPanel item={item} index={0} problems={[]} position={1} count={1} onClose={() => {}} priceField={null}
    edited={false} sirMode={false} itsMode={false} loading={props.loading ?? false} onChangeCode={() => {}} onToggleIncluded={() => {}} onAntiDumpingChoice={() => {}}
    aiNote={props.aiNote} onRejectCheck={props.onRejectCheck} />)
}
const rejectButton = () => screen.queryByRole('button', { name: 'Вернуть прежнюю цену' })

afterEach(cleanup)

describe('RowPanel: «Вернуть прежнюю цену» у правки проверки ИИ', () => {
  it('заметка проверки ИИ и проп задан — кнопка под заметкой, нажатие вызывает проп', () => {
    const onRejectCheck = vi.fn()
    panel({ aiNote: CHECK_NOTE, onRejectCheck })
    expect(screen.getByText(CHECK_NOTE)).toBeTruthy()
    const button = rejectButton()
    expect(button).not.toBeNull()
    expect((button as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(button as HTMLButtonElement)
    expect(onRejectCheck).toHaveBeenCalledTimes(1)
  })

  it('обычная оценка ИИ (заметка без «Проверка ИИ: ») — кнопки нет', () => {
    panel({ aiNote: 'оценка ИИ: игрушки из пластика', onRejectCheck: vi.fn() })
    expect(rejectButton()).toBeNull()
  })

  it('заметка «Проверка ИИ» не в начале — кнопки нет', () => {
    panel({ aiNote: `Цена: ${CHECK_NOTE}`, onRejectCheck: vi.fn() })
    expect(rejectButton()).toBeNull()
  })

  it('без пропа (подбор сейчас невозможен) — кнопки нет', () => {
    panel({ aiNote: CHECK_NOTE })
    expect(screen.getByText(CHECK_NOTE)).toBeTruthy()
    expect(rejectButton()).toBeNull()
  })

  it('без заметки — кнопки нет', () => {
    panel({ onRejectCheck: vi.fn() })
    expect(rejectButton()).toBeNull()
  })

  it('идёт расчёт (loading) — кнопка неактивна, нажатие не вызывает проп', () => {
    const onRejectCheck = vi.fn()
    panel({ aiNote: CHECK_NOTE, onRejectCheck, loading: true })
    const button = rejectButton() as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(onRejectCheck).not.toHaveBeenCalled()
  })
})
