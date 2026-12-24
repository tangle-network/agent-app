import type { Meta, StoryObj } from '@storybook/react'
import { Bot, CircleUserRound, Gauge } from 'lucide-react'
import { useEffect, useState, type MouseEvent } from 'react'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { Button, Input, SettingsRow, SettingsSection, Switch, Textarea } from '@tangle-network/ui/primitives'
import { SettingsDialog, type SettingsLinkProps, type SettingsNavSection } from '../../settings-react'

type SectionId = 'account' | 'usage' | 'agent'

const sections: SettingsNavSection[] = [
  { id: 'account', label: 'Account', href: '/settings/account', icon: CircleUserRound },
  { id: 'usage', label: 'Usage', href: '/settings/usage', icon: Gauge },
  { id: 'agent', label: 'Agent', href: '/settings/agent', icon: Bot },
]

function AccountSections() {
  const [name, setName] = useState('Rowan Vale')
  const [digest, setDigest] = useState(true)
  return (
    <>
      <SettingsSection id="profile" title="Profile">
        <SettingsRow label="Display name" htmlFor="settings-display-name">
          <Input id="settings-display-name" value={name} onChange={(event) => setName(event.target.value)} />
        </SettingsRow>
        <SettingsRow label="Email" value="rowan@fieldnote.example" />
        <SettingsRow label="Workspace" value="Fieldnote operations" />
      </SettingsSection>
      <SettingsSection id="preferences" title="Preferences">
        <SettingsRow label="Weekly account digest" htmlFor="settings-digest" layout="compact" description="A Monday summary of usage and invitations.">
          <Switch id="settings-digest" checked={digest} onCheckedChange={setDigest} />
        </SettingsRow>
      </SettingsSection>
    </>
  )
}

function UsageSections() {
  return (
    <>
      <SettingsSection id="current-usage" title="December usage" description="December 1–31 · Team plan">
        <SettingsRow label="Agent runs" value="1,284 of 2,000" />
        <SettingsRow label="Sandbox compute" value="38h 12m" />
        <SettingsRow label="File storage" value="6.8 GB of 20 GB" />
      </SettingsSection>
      <SettingsSection id="spend" title="Spend" description="Usage resets on January 1.">
        <SettingsRow label="Current charges" value="$184.20" />
        <SettingsRow label="Included credit" value="$50.00 applied" />
        <SettingsRow label="Billing history" layout="compact">
          <Button type="button" variant="outline">View invoices</Button>
        </SettingsRow>
      </SettingsSection>
    </>
  )
}

function AgentSections() {
  const [instructions, setInstructions] = useState('Write in plain English. Cite the source for every account claim.')
  const [dailyRun, setDailyRun] = useState(true)
  return (
    <>
      <SettingsSection id="agent-defaults" title="Agent defaults">
        <SettingsRow label="Custom instructions" htmlFor="settings-instructions" layout="stacked" description="Applies to new chats and the next scheduled run.">
          <Textarea id="settings-instructions" value={instructions} onChange={(event) => setInstructions(event.target.value)} />
        </SettingsRow>
        <SettingsRow label="Tables and charts" value="Enabled for every workspace member" />
      </SettingsSection>
      <SettingsSection id="run-policy" title="Run policy">
        <SettingsRow label="Daily account review" htmlFor="settings-daily-run" layout="compact" description="Runs at 09:00 America/New_York on billed compute.">
          <Switch id="settings-daily-run" checked={dailyRun} onCheckedChange={setDailyRun} />
        </SettingsRow>
        <SettingsRow label="External publishing" value="Always ask first" />
      </SettingsSection>
    </>
  )
}

function DialogDemo({ initialSection = 'account', initiallyOpen = true }: { initialSection?: SectionId; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  const [activeId, setActiveId] = useState<SectionId>(initialSection)
  useEffect(() => {
    const followRoute = () => {
      const section = new URL(window.location.href).searchParams.get('settingsSection')
      if (section === 'account' || section === 'usage' || section === 'agent') setActiveId(section)
    }
    window.addEventListener('popstate', followRoute)
    return () => window.removeEventListener('popstate', followRoute)
  }, [])
  function RouterLink({ href, onClick, children, ...props }: SettingsLinkProps) {
    return <a href={href} {...props} onClick={(event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event)
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      const id = href.split('/').pop() as SectionId
      const storyUrl = new URL(window.location.href)
      storyUrl.searchParams.set('settingsSection', id)
      storyUrl.hash = ''
      window.history.pushState(null, '', storyUrl)
      setActiveId(id)
    }}>{children}</a>
  }
  return (
    <main className="min-h-[140vh] bg-background p-6 text-foreground">
      <div data-settings-story-host className="overflow-hidden rounded-lg border border-border p-4">
        <p className="mb-3 text-sm text-muted-foreground">The embedding application can clip overflow.</p>
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>Open settings</Button>
      </div>
      <SettingsDialog
        open={open}
        onOpenChange={setOpen}
        title="Workspace settings"
        description="Fieldnote operations"
        meta="Team plan · 4 members"
        sections={sections}
        activeId={activeId}
        LinkComponent={RouterLink}
      >
        {activeId === 'account' ? <AccountSections /> : activeId === 'usage' ? <UsageSections /> : <AgentSections />}
      </SettingsDialog>
    </main>
  )
}

const meta = {
  title: 'Settings/Settings dialog',
  component: DialogDemo,
  parameters: {
    layout: 'fullscreen',
    viewport: { options: {
      desktop: { name: 'Desktop', styles: { width: '1280px', height: '900px' } },
      phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
    } },
  },
  args: { initialSection: 'account', initiallyOpen: true },
  argTypes: {
    initialSection: { control: 'inline-radio', options: ['account', 'usage', 'agent'] },
    initiallyOpen: { control: 'boolean' },
  },
} satisfies Meta<typeof DialogDemo>

export default meta
type Story = StoryObj<typeof meta>

export const DarkDesktop: Story = { globals: { agentTheme: 'agent-dark', viewport: { value: 'desktop' } } }
export const LightDesktop: Story = { globals: { agentTheme: 'agent-light', viewport: { value: 'desktop' } } }
export const DarkPhone: Story = { globals: { agentTheme: 'agent-dark', viewport: { value: 'phone' } } }
export const LightPhone: Story = { globals: { agentTheme: 'agent-light', viewport: { value: 'phone' } } }
export const Usage: Story = { args: { initialSection: 'usage' } }
export const Agent: Story = { args: { initialSection: 'agent' } }

export const KeyboardAndClipping: Story = {
  args: { initiallyOpen: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const view = within(canvasElement.ownerDocument.body)
    const opener = canvas.getByRole('button', { name: 'Open settings' })
    opener.scrollIntoView({ block: 'center' })
    const openedScroll = window.scrollY
    await userEvent.click(opener)
    const dialog = await view.findByRole('dialog', { name: 'Workspace settings' })
    const host = canvasElement.querySelector('[data-settings-story-host]')!
    await expect(host.contains(dialog)).toBe(false)
    await expect(getComputedStyle(dialog).position).toBe('fixed')
    const bounds = dialog.getBoundingClientRect()
    await expect(bounds.left).toBeGreaterThanOrEqual(0)
    await expect(bounds.right).toBeLessThanOrEqual(window.innerWidth)
    for (let index = 0; index < 7; index += 1) {
      await userEvent.tab()
      await expect(dialog.contains(document.activeElement)).toBe(true)
    }
    const usage = view.getByRole('link', { name: 'Usage' })
    usage.focus()
    await userEvent.keyboard('{Enter}')
    await view.findByRole('heading', { name: 'December usage' })
    await expect(usage.getAttribute('href')).toBe('/settings/usage')
    window.location.hash = 'spend'
    await waitFor(() => expect(document.activeElement?.id).toBe('spend-title'))
    if (window.matchMedia('(max-width: 40rem)').matches) {
      const navBounds = view.getByRole('navigation', { name: 'Settings sections' }).getBoundingClientRect()
      const targetBounds = view.getByRole('region', { name: 'Spend' }).getBoundingClientRect()
      await expect(targetBounds.top).toBeGreaterThanOrEqual(navBounds.bottom)
    }
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(view.queryByRole('dialog')).toBeNull())
    await expect(opener).toHaveFocus()
    await expect(window.scrollY).toBe(openedScroll)
  },
}
