// @vitest-environment jsdom
/** The tiles of what can be connected stand in the app's own order when it asks for that. When it doesn't, the plans most people have come first. */
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ConnectPlans, useModelPlans, type ModelPlansDocument } from '../../src/settings-react'

const listed = (how: 'sign-in' | 'key', plans: [string, string][]) => plans.map(([id, label]) => ({ id, label, how }))
const load = async (): Promise<ModelPlansDocument> => ({ plans: [], selectedPlanId: null, personalSandbox: { connected: true }, providers: [
  ...listed('sign-in', [['openrouter', 'OpenRouter'], ['claude-subscription', 'Claude']]),
  ...listed('key', [['deepseek', 'DeepSeek'], ['gemini', 'Google Gemini'], ['xai', 'xAI']]),
] })
function Plans({ keepOrder }: { keepOrder?: boolean }) {
  return <ConnectPlans adding keepOrder={keepOrder} plans={useModelPlans({ load })}/>
}
const names = async (list: string) => within(await screen.findByRole('list', { name: list })).getAllByRole('button').map(tile => tile.getAttribute('aria-label'))
afterEach(cleanup)

it('keeps the order an app hands over', async () => {
  render(<Plans keepOrder/>)
  expect(await names('Sign in')).toEqual(['Connect OpenRouter', 'Connect Claude'])
  expect(await names('Paste a key')).toEqual(['Connect DeepSeek', 'Connect Google Gemini', 'Connect xAI'])
})

it('puts the plans most people have first for every other app', async () => {
  render(<Plans/>)
  expect(await names('Sign in')).toEqual(['Connect Claude', 'Connect OpenRouter'])
  expect(await names('Paste a key')).toEqual(['Connect xAI', 'Connect Google Gemini', 'Connect DeepSeek'])
})
