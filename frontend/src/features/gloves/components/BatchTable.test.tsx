// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { BatchTable } from './BatchTable'

afterEach(cleanup)

it('щелчок по фото открывает просмотр со всеми фото строки, начиная с выбранного', async () => {
  const row = { photos: ['a.png', 'b.png', 'c.png'], model: 'N-1', name: 'Перчатки', code: '', brand: '', places: '1', pairs: '1', grossKg: '1' }
  render(<BatchTable rows={[row]} onBrand={() => {}} />)

  await userEvent.click(screen.getByRole('button', { name: 'Открыть фото 2, N-1' }))

  expect(screen.getByRole('dialog', { name: 'Фотографии товара' })).toBeTruthy()
  expect(screen.getByAltText('Фото товара 2 из 3')).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})
