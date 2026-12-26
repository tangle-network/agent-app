// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import type { CatalogModel } from '../runtime/model-catalog'
import { AgentSessionControls } from './agent-session-controls'
import { ModelPicker } from './model-picker'

const model = (row: Partial<CatalogModel> & Pick<CatalogModel, 'id' | 'name'>): CatalogModel =>
  ({ provider: 'together', supportsTools: true, supportsReasoning: false, featured: false, ...row })
const names = () => screen.getAllByRole('option').map(row => row.querySelector('.tc-choice-name')?.textContent)

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
})

it('says one thing under a name, searches by words and draws the maker', () => {
  const badge = vi.fn((provider: string) => <i>{provider}</i>)
  render(<ModelPicker value="a" onChange={vi.fn()} renderProviderBadge={badge} noMatches={query => `Nothing for ${query}`}
    models={[
      model({ id: 'b', name: 'Kimi K3', capability: 'Your key', status: 'unavailable', statusReason: 'Unavailable right now.' }),
      model({ id: 'a', name: 'GPT-5.6', maker: 'openai', capability: 'Included', pricing: { prompt: '0.000003' } }),
    ]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Model GPT-5.6' }))
  expect(screen.getAllByRole('option').map(row => row.textContent)).toEqual(['openaiGPT-5.6Included$3 for reading', 'togetherKimi K3Unavailable right now.'])
  expect(screen.getByRole('option', { name: /Kimi K3/ }).getAttribute('aria-disabled')).toBe('true')
  const search = screen.getByPlaceholderText('Find a model')
  fireEvent.change(search, { target: { value: '5 6 gpt' } })
  expect(names()).toEqual(['GPT-5.6'])
  fireEvent.change(search, { target: { value: 'llama' } })
  expect(screen.getByText('Nothing for llama')).toBeTruthy()
})

it('keeps the host’s groups in order, each model in the first it matches', () => {
  render(<ModelPicker value="saved/gone" onChange={vi.fn()} priorityGroup={{ label: 'Yours', match: row => row.id === 'c' }}
    groups={[{ key: 'latest', label: 'Latest', match: row => row.id !== 'b' }]}
    models={['a', 'b', 'c'].map(id => model({ id, name: 'Model ' + id }))} />)
  fireEvent.click(screen.getByRole('button', { name: 'Model saved/gone' }))
  expect(screen.getAllByRole('group').map(group => within(group).getAllByRole('option').map(row => row.textContent).join())).toEqual(['Model cTogether AI', 'Model aTogether AI', 'Model bTogether AI'])
  expect(['Yours', 'Latest', 'Other models'].map(name => screen.getByRole('group', { name }).querySelector('.tc-choice-name')?.textContent)).toEqual(['Model c', 'Model a', 'Model b'])
  // The saved model the catalogue lost is shown, and cannot be chosen again.
  expect(screen.getByRole('option', { name: /saved\/gone/ }).textContent).toContain('Not offered here')
})

it('keeps a host’s own groups, says whose plan pays in place of a price, and never lets a refused model be chosen', () => {
  const onChange = vi.fn(), pricing = { prompt: '0.000005', completion: '0.000025' }
  const groups = [{ key: 'now', label: 'Runs now', match: (row: CatalogModel) => row.id === 'now' }, { key: 'plan', label: 'On your own plan', match: (row: CatalogModel) => !!row.paidBy },
    { key: 'more', label: 'More models', match: (row: CatalogModel) => row.status !== 'unavailable' }, { key: 'refused', label: 'Not available right now', match: () => true }]
  render(<ModelPicker value="now" onChange={onChange} groups={groups} models={[
    model({ id: 'refused', name: 'Model refused', featured: true, pricing, status: 'unavailable', statusReason: 'Out of capacity' }),
    model({ id: 'more', name: 'Model more', featured: true, pricing }), model({ id: 'plan', name: 'Model plan', pricing, paidBy: 'Your Claude plan' }), model({ id: 'now', name: 'Model now' })]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Model Model now' }))
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(groups.map(({ label }) => label))
  expect(names()).toEqual(['Model now', 'Model plan', 'Model more', 'Model refused'])
  const refused = screen.getByRole('option', { name: /refused/ }), plan = screen.getByRole('option', { name: /Model plan/ })
  expect(refused.textContent).toContain('Out of capacity')
  fireEvent.click(refused)
  expect(onChange).not.toHaveBeenCalled()
  expect(plan.querySelector('.tc-choice-price')?.textContent).toBe('Your Claude plan')
  expect(plan.textContent).not.toContain('$')
  fireEvent.click(plan)
  expect(onChange).toHaveBeenCalledWith('plan')
})

it('is the list in a form too, with a default, and in the session’s controls when the catalogue failed', () => {
  const onChange = vi.fn(), onRetry = vi.fn()
  const { unmount } = render(<><label id="name">Default model</label>
    <ModelPicker variant="field" aria-labelledby="name" value="a" onChange={onChange} defaultOption={{ label: 'Product default' }} models={[model({ id: 'a', name: 'Model a' })]} /></>)
  fireEvent.click(screen.getByRole('button', { name: 'Default model' }))
  fireEvent.click(screen.getByRole('option', { name: 'Product default' }))
  expect(onChange).toHaveBeenCalledWith('')
  unmount()
  render(<AgentSessionControls models={[]} model="a" onModelChange={() => {}} harness="opencode" onHarnessChange={() => {}} effort="low" onEffortChange={() => {}}
    modelsError="" onModelsRetry={onRetry} />)
  fireEvent.click(screen.getByRole('button', { name: /^model a/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Model a' }))
  expect(screen.getByRole('alert').textContent).toContain('Couldn’t load the models.')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(onRetry).toHaveBeenCalledOnce()
})
