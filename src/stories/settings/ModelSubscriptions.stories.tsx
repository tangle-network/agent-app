import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { ConnectPlans, ModelPlansSection, useModelPlans } from '../../settings-react/model-plans'
import type { PlanErrand } from '../../settings-react/plan-rows'
import { AgentProfilePicker } from '@tangle-network/sandbox-ui/chat'
import { InferenceConnectionPicker, type InferenceSelection } from '../../settings-react/inference-connection-picker'
import { createPlansBackend, type PlansBackendOptions } from './plans-backend'

/** Press Connect: the window opens a stand-in page, and the vendor approves by itself some seconds later. */
function Plans({ apps, errand, bare, adding, ended, ...options }: PlansBackendOptions & { apps?: boolean; errand?: PlanErrand; bare?: boolean; adding?: boolean; ended?: string }) {
  const [backend] = useState(() => {
    const made = createPlansBackend(options)
    if (ended) made.end(ended, 'You were signed out there.')
    return made
  })
  const plans = useModelPlans({ request: backend.request })
  return <div className="mx-auto max-w-3xl p-2 sm:p-6">
    {bare || adding ? <ConnectPlans plans={plans} errand={errand} adding={adding}/>
      : <ModelPlansSection plans={plans} choose={!apps} apps={apps ? backend.apps : undefined} errand={errand}/>}
  </div>
}

const meta: Meta<typeof Plans> = { title: 'Settings/Plans', component: Plans, parameters: { layout: 'fullscreen' } }
export default meta
type Story = StoryObj<typeof Plans>

export const NothingConnected: Story = {}
export const Connected: Story = { args: { connected: ['claude-subscription', 'codex'] } }
/** The page of the account that owns the plans: each app that can use one is a switch. */
export const WhichAppsUseThem: Story = { args: { connected: ['claude-subscription', 'codex'], apps: true } }
/** Reconnect renews the login in the plan's own row. */
export const SignedOutAtTheVendor: Story = { args: { connected: ['claude-subscription', 'codex'], ended: 'claude-subscription' } }
export const WithApiKeys: Story = { args: { connected: ['codex'], keys: true } }
/** ChatGPT has no paid plan, Kimi's code runs out, Grok's sign-in can't start, Copilot was signed out. Gemini doesn't open: after 15 seconds
 *  the row and the window say it takes long. Try again goes on with it, and it opens after 24 seconds. */
export const EachProblem: Story = { args: { cases: { codex: 'no-plan', 'kimi-code': 'expires', grok: 'refused', 'github-copilot': 'signed-out', gemini: 'late' } } }
/** For a dialog over a list of what is connected: ChatGPT is, so it is only another account here. Claude says on its tile what it can't run.
 *  Grok has a sentence to read, on pointing and after the press. One plan can't be connected here yet, and says so. */
export const OnlyWhatCanBeAdded: Story = { args: { adding: true, connected: ['codex'], keys: true, off: 'Not here yet',
  says: { 'claude-subscription': { runs: 'Runs your plays. Not chats yet.' }, grok: { note: 'Uses the same limits as the vendor’s own app.' } } } }
/** A play waits for a plan: it comes first, and the page goes back by itself. */
export const APlayIsWaiting: Story = { args: { bare: true, errand: {
  said: '“Tiny sailing” is waiting for a Claude plan.', note: 'Machinist’s plays can use this plan too.', providers: ['claude-subscription'],
  after: 'Taking you back to your play…', use: 'Use this plan', done: () => new Promise(resolve => setTimeout(resolve, 2_000)),
} } }

/** Draft-only selection beside a saved profile. Selecting another credential keeps the profile. */
export const ProfileRun: StoryObj = {
  render: function ProfileRunStory() {
    const [profile, setProfile] = useState('researcher')
    const [choice, setChoice] = useState<InferenceSelection | null>(null)
    return <div className="grid w-full min-w-0 max-w-md gap-5">
      <AgentProfilePicker value={profile} onChange={setProfile}
        profiles={[{id:'researcher', name:'Researcher'}, {id:'reviewer', name:'Reviewer'}]}/>
      <InferenceConnectionPicker label="Inference for this run" defaultLabel="Profile default" value={choice} onChange={setChoice}
        connections={[{id:'personal-plan', label:'Personal coding plan', model:'model-a', models:['model-a','model-b']},
          {id:'workspace-api', label:'Workspace API key', model:'model-c'}]}/>
    </div>
  },
}
