// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { CatalogModel } from '../runtime/model-catalog'
import { ModelPicker } from './model-picker'

const model = (row: Partial<CatalogModel> & Pick<CatalogModel, 'id' | 'name'>): CatalogModel =>
  ({ provider: 'together', supportsTools: true, supportsReasoning: false, featured: false, ...row })

it('says one thing under a name, searches by words and draws the maker', () => {
  const badge = vi.fn((provider: string) => <i>{provider}</i>)
  render(<ModelPicker value="a" onChange={vi.fn()} renderProviderBadge={badge} noMatches={query => `Nothing for ${query}`}
    models={[
      { ...model({ id: 'a', name: 'GPT-5.6', maker: 'openai', capability: 'Included' }), capabilityMarks: <b>mark</b> },
      model({ id: 'b', name: 'Kimi K3', capability: 'Your key', status: 'unavailable', statusReason: 'Unavailable right now.' }),
    ]} />)
  const trigger = screen.getByRole('button', { name: 'GPT-5.6' })
  fireEvent.click(trigger)
  expect(document.getElementById(trigger.getAttribute('aria-controls')!)).toBe(screen.getByRole('dialog', { name: 'Choose a model' }))
  expect(screen.getByTitle('GPT-5.6 (a)').textContent).toBe('openaiGPT-5.6mark Included')
  expect(screen.getByTitle('Kimi K3 (b)').textContent).toBe('togetherKimi K3Unavailable right now.')
  const search = screen.getByRole('combobox', { name: 'Search models' })
  fireEvent.change(search, { target: { value: '5 6 gpt' } })
  expect(screen.getAllByRole('option')).toHaveLength(1)
  fireEvent.change(search, { target: { value: 'llama' } })
  expect(screen.getByText('Nothing for llama')).toBeTruthy()
})
