import type { Meta, StoryObj } from '@storybook/react'
import { useState } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { Button, Dialog, DialogContent, DialogTitle, DialogTrigger, Field } from '@tangle-network/ui/primitives'
import { AddressInput } from '../../web-react'

const directory = [
  { value: '17 Orchard Terrace, Unit 2', label: '17 Orchard Terrace', detail: 'Unit 2' },
  { value: '17 Orchard Terrace, Unit 4', label: '17 Orchard Terrace', detail: 'Unit 4' },
  { value: '17 Orchard Way' },
  { value: '17 Orchard Lane, North Building, Loading entrance beside the east courtyard' },
  { value: '17 Orchard Road' },
]

function AddressForm({ offline = false }: { offline?: boolean }) {
  const [address, setAddress] = useState('')
  const [saved, setSaved] = useState('')
  return <form className="grid min-w-0 gap-4" onSubmit={event => {
    event.preventDefault()
    setSaved(address)
  }}>
    <Field label="Site address" htmlFor="site">
      <AddressInput id="site" name="site" required value={address} onChange={setAddress}
        placeholder="17 Orchard Terrace" attribution="Office directory"
        lookup={async query => {
          if (offline) throw new Error('Directory offline')
          return directory.filter(row => row.value.toLowerCase().includes(query.toLowerCase()))
        }} />
    </Field>
    <div className="flex flex-wrap items-center justify-end gap-3">
      {saved && <output className="mr-auto text-sm text-muted-foreground">{saved}</output>}
      <Button type="submit">Save address</Button>
    </div>
  </form>
}

function Demo({ dialog = false, offline = false }: { dialog?: boolean, offline?: boolean }) {
  return <main className="grid min-h-dvh place-items-center bg-background p-4 text-foreground">
    {dialog ? <Dialog defaultOpen>
      <DialogTrigger asChild><Button>Edit site</Button></DialogTrigger>
      <DialogContent className="overflow-hidden" aria-describedby={undefined}>
        <DialogTitle>Edit site</DialogTitle>
        <AddressForm />
      </DialogContent>
    </Dialog> : <section className="w-full max-w-md overflow-hidden p-1">
      <AddressForm offline={offline} />
    </section>}
  </main>
}

const meta: Meta<typeof Demo> = {
  title: 'Workspace/Address input',
  component: Demo,
  parameters: { layout: 'fullscreen' },
}
export default meta
type Story = StoryObj<typeof Demo>
export const Directory: Story = {}
export const InDialog: Story = { args: { dialog: true } }
export const Offline: Story = { args: { offline: true } }

export const ReopenByKeyboard: Story = {
  args: { dialog: true },
  play: async ({ canvasElement }) => {
    const view = within(canvasElement.ownerDocument.body)
    const address = await view.findByRole('combobox', { name: /Site address/ })
    await userEvent.type(address, '17 Orchard')
    await view.findByRole('option', { name: '17 Orchard Terrace Unit 4' })
    await userEvent.keyboard('{Escape}')
    await expect(view.queryByRole('listbox')).toBeNull()
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    await expect(address).toHaveValue('17 Orchard Terrace, Unit 4')
    await expect(address.closest('form')?.querySelector('output')).toBeNull()
  },
}
