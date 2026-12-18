// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ChannelConnect, ChannelConversation, ChannelVerificationPanel, ChannelsProvider, EmailChannel, LinePayPage, NumberChannel, WhatsAppChannel, channelMessageLink, safeCheckoutUrl } from '../../src/channels'
import { channelAttachment, channelLine, channelMessage, channelTest, createChannelsFixture, numberOrder } from '../../src/stories/fixtures/channels'
import type { ReactNode } from 'react'

function mount(child: ReactNode, configure?: (fake: ReturnType<typeof createChannelsFixture>) => void) {
  const fake = createChannelsFixture()
  configure?.(fake)
  return { ...fake, ...render(<ChannelsProvider client={fake.client} pollInterval={false}>{child}</ChannelsProvider>) }
}

describe('rendered channel surfaces', () => {
  it('opens a blank native message only for the direct SMS address the host supplied', () => {
    const direct = { transport: 'sms', address: '+15550100003' } as const
    expect(channelMessageLink(direct)).toBe('sms:+15550100003')
    expect(channelMessageLink(direct, 'TEST x')).toBe('sms:+15550100003?body=TEST%20x')
    expect(channelMessageLink({ ...direct, address: '+1234567' })).toBeNull()
    expect(channelMessageLink({ ...direct, address: '+1234567' }, 'TEST x')).toBeNull()
    expect(channelMessageLink({ ...direct, address: '+15550100003?body=unexpected' })).toBeNull()
    expect(channelMessageLink({ ...direct, routerAddress: '+15550100004', connect: 'connect @demo' })).toBeNull()
    expect(channelMessageLink({ ...direct, transport: 'voice' })).toBeNull()
  })

  it('shows shared-router instructions without exposing a confirmation secret', async () => {
    mount(<ChannelVerificationPanel lineId="ln_demo" />, fake => { fake.state.test = channelTest() })
    expect(await screen.findByText('connect @helper')).toBeTruthy()
    expect(screen.getByText('TEST example-only')).toBeTruthy()
    expect(screen.getByText('Then send this to the number Inkbox sends you:')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Text it now' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Connect iMessage' }).getAttribute('href')).toBe('sms:+15550100001?body=connect%20%40helper')
    expect(screen.queryByRole('button', { name: 'Turn on messaging' })).toBeNull()
  })

  it('opens a dedicated iMessage line directly with the verification message', async () => {
    mount(<ChannelVerificationPanel lineId="ln_demo" />, fake => {
      fake.state.test = channelTest()
      fake.state.line = channelLine({ address: '+15550100003', connect: null, routerAddress: null })
    })
    expect((await screen.findByRole('link', { name: 'Text it now' })).getAttribute('href'))
      .toBe('sms:+15550100003?body=TEST%20example-only')
    expect(screen.queryByRole('link', { name: 'Connect iMessage' })).toBeNull()
    expect(screen.queryByText('Then send this to the number Inkbox sends you:')).toBeNull()
  })

  it('requires a second explicit click to stop verification', async () => {
    const user = userEvent.setup()
    const fake = mount(<ChannelVerificationPanel lineId="ln_demo" />, value => { value.state.test = channelTest() })
    const reset = vi.spyOn(fake.client.setup, 'reset')
    await user.click(await screen.findByRole('button', { name: 'Stop this test' }))
    expect(reset).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirm stop' }))
    await waitFor(() => expect(reset).toHaveBeenCalledWith('ln_demo', 'test_demo'))
  })

  it('renders expired, uncertain, review, and sending states explicitly', async () => {
    const fake = createChannelsFixture()
    fake.state.test = { ...channelTest(), expired: true }
    const view = render(<ChannelsProvider client={fake.client} pollInterval={false}><ChannelVerificationPanel lineId="ln_demo" /></ChannelsProvider>)
    expect(await screen.findByText(/This test expired/)).toBeTruthy()
    for (const [status, text] of [['uncertain', /reply result is uncertain/], ['needs_review', /needs operator review/], ['sending', /reply is being sent/]] as const) {
      fake.state.test = channelTest(status)
      fireEvent.click(screen.getByRole('button', { name: 'Refresh channel status' }))
      expect(await screen.findByText(text)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Send test reply' })).toBeNull()
    }
    view.unmount()
  })

  it('reports verified and active only when both evidence and attachment are returned', async () => {
    mount(<ChannelVerificationPanel lineId="ln_demo" />, fake => { fake.state.test = channelTest('verified'); fake.state.line = channelLine({ attachment: channelAttachment() }) })
    expect(await screen.findByText(/Both directions verified. Answering iMessage messages/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Turn on messaging' })).toBeNull()
  })

  it('selects a WhatsApp connection and owned number with keyboard and pointer input', async () => {
    const user = userEvent.setup()
    const fake = mount(<WhatsAppChannel />)
    const fromConnection = vi.spyOn(fake.client.lines, 'fromConnection')
    const connection = await screen.findByRole('combobox', { name: 'Connection' })
    await user.selectOptions(connection, 'conn_demo')
    await user.click(screen.getByRole('button', { name: 'Show owned numbers' }))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'WhatsApp number' }), 'number_demo')
    const button = screen.getByRole('button', { name: 'Connect channel' })
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(fromConnection).toHaveBeenCalledWith({ transport: 'whatsapp', connectionId: 'conn_demo', phoneNumberId: 'number_demo' }))
    expect(await screen.findByRole('button', { name: 'Start channel test' })).toBeTruthy()
  })

  it('connects a mailbox through the same UI without direct provider calls', async () => {
    const user = userEvent.setup()
    const fake = mount(<EmailChannel />)
    const fromEmail = vi.spyOn(fake.client.setup, 'fromEmail')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Connection' }), 'conn_demo')
    await user.type(screen.getByRole('textbox', { name: 'Mailbox address' }), 'HELLO@EXAMPLE.COM')
    await user.click(screen.getByRole('button', { name: 'Connect channel' }))
    await waitFor(() => expect(fromEmail).toHaveBeenCalledWith({ connectionId: 'conn_demo', address: 'hello@example.com' }))
    expect(await screen.findByText('Email · hello@example.com')).toBeTruthy()
  })

  it('requires an owned voice number without offering a text verification flow', async () => {
    const user = userEvent.setup()
    const fake = mount(<ChannelConnect transport="voice" />)
    const fromConnection = vi.spyOn(fake.client.lines, 'fromConnection')
    const whatsappNumbers = vi.spyOn(fake.client.setup, 'whatsappNumbers')
    const verification = vi.spyOn(fake.client.setup, 'verification')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Connection' }), 'conn_demo')
    const button = screen.getByRole('button', { name: 'Connect channel' })
    expect(button).toHaveProperty('disabled', true)
    const number = screen.getByRole('textbox', { name: 'Existing provider number ID' })
    await user.type(number, '   ')
    expect(button).toHaveProperty('disabled', true)
    await user.type(number, 'voice_number')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(fromConnection).toHaveBeenCalledWith({ transport: 'voice', connectionId: 'conn_demo', phoneNumberId: 'voice_number' }))
    expect(await screen.findByText(/Voice calls require host-managed setup/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start channel test' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Turn on messaging' })).toBeNull()
    expect(whatsappNumbers).not.toHaveBeenCalled()
    expect(verification).not.toHaveBeenCalled()
  })

  it('connects Telegram without a number and gives Telegram-specific test instructions', async () => {
    const user = userEvent.setup()
    const fake = mount(<ChannelConnect transport="telegram" />)
    const fromConnection = vi.spyOn(fake.client.lines, 'fromConnection')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Connection' }), 'conn_demo')
    expect(screen.queryByRole('textbox', { name: 'Existing provider number ID' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Connect channel' }))
    await waitFor(() => expect(fromConnection).toHaveBeenCalledWith({ transport: 'telegram', connectionId: 'conn_demo' }))
    await user.click(await screen.findByRole('button', { name: 'Start channel test' }))
    expect(await screen.findByText('In Telegram, send this to @helper:')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Text it now' })).toBeNull()
  })

  it.each(['voice', 'telegram'] as const)('never sends %s to an SMS deep link', transport => {
    expect(channelMessageLink(channelLine({ transport, address: '+15550100003', connect: null, routerAddress: null }), 'TEST x')).toBeNull()
  })

  it('does not treat an attached voice line and text proof as verified calls', async () => {
    const fake = mount(<ChannelVerificationPanel lineId="ln_demo" />, fixture => {
      fixture.state.line = channelLine({ transport: 'voice', address: '+15550100003', connect: null, routerAddress: null, attachment: channelAttachment() })
      fixture.state.test = channelTest('verified')
    })
    const verification = vi.spyOn(fake.client.setup, 'verification')
    expect(await screen.findByText(/Voice calls require host-managed setup/)).toBeTruthy()
    expect(screen.queryByText(/Both directions verified/)).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Refresh channel status'])
    expect(verification).not.toHaveBeenCalled()
  })

  it('shows read failures instead of an empty conversation', async () => {
    mount(<ChannelConversation lineId="ln_demo" threadId="thread_demo" />, fake => {
      fake.client.lines.threads = () => ({ list: async () => [], messages: async () => { throw new Error('History permission denied') } })
    })
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('History permission denied'))
    expect(screen.queryByText('No messages in this conversation yet.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('renders inbound, outbound, and failed delivery without claiming they were sent', async () => {
    mount(<ChannelConversation lineId="ln_demo" threadId="thread_demo" />, fake => {
      fake.state.messages = [channelMessage('out', { direction: 'out', createdAt: '2026-09-24T12:02:00Z', text: 'A reply', status: 'failed', errorCode: 'delivery_refused' }), channelMessage()]
    })
    const log = await screen.findByRole('log')
    const rows = within(log).getAllByRole('listitem')
    expect(rows[0]?.textContent).toContain('Incoming')
    expect(rows[1]?.textContent).toContain('failed · delivery_refused')
  })

  it('does not label an acquired number verified', async () => {
    mount(<NumberChannel transport="sms" />, fake => { fake.state.orders = [numberOrder()] })
    expect(await screen.findByText('Number acquired — channel setup next')).toBeTruthy()
    expect(screen.queryByText('Verified from your phone')).toBeNull()
    expect((screen.getByRole('button', { name: 'See activation price' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('requires activation terms and consent in the number purchase UI', async () => {
    const user = userEvent.setup()
    const fake = mount(<NumberChannel transport="sms" />)
    const create = vi.spyOn(fake.client.ordering!.numbers, 'create')
    await user.click(await screen.findByRole('button', { name: 'See activation price' }))
    const order = await screen.findByRole('button', { name: 'Order for $15.00' })
    expect((order as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/This is a one-time activation charge/)).toBeTruthy()
    await user.click(screen.getByRole('checkbox'))
    await user.click(order)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  })

  it('shows secure checkout but never treats returning as paid', async () => {
    const user = userEvent.setup()
    mount(<LinePayPage lineId="ln_demo" />)
    await screen.findByText('Helper line')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Continue to checkout' }))
    expect((await screen.findByRole('link', { name: 'Open secure checkout' })).getAttribute('href')).toBe('https://checkout.example.com/session')
    expect(screen.queryByText('Your paid allowance is active.')).toBeNull()
  })

  it('renders absent payment capability without offering checkout', () => {
    mount(<LinePayPage lineId="ln_demo" />, fake => { delete fake.client.payment })
    expect(screen.getByText('Payments are unavailable for this line.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Continue to checkout' })).toBeNull()
  })

  it('validates public message and checkout links', () => {
    expect(channelMessageLink(channelLine({ transport: 'email', address: 'a@example.com', connect: null, routerAddress: null }), 'TEST x')).toBe('mailto:a%40example.com?subject=Channel%20test&body=TEST%20x')
    expect(channelMessageLink(channelLine({ address: 'javascript:alert(1)', connect: null, routerAddress: null }), 'x')).toBeNull()
    expect(channelMessageLink(channelLine({ connect: null }), 'TEST x')).toBeNull()
    expect(channelMessageLink(channelLine({ routerAddress: null }), 'TEST x')).toBeNull()
    expect(() => safeCheckoutUrl('https://user:password@example.com')).toThrow()
    expect(() => safeCheckoutUrl('//example.com/evil')).toThrow()
    expect(() => safeCheckoutUrl('/\\example.com')).toThrow()
    expect(safeCheckoutUrl('/checkout/line')).toBe('/checkout/line')
  })
})
