// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { CHAT_MESSAGE_SELECTORS } from '../journeys/continuity'
import { ChatMessages, useChatScroll, type ChatUiMessage } from './index'

afterEach(cleanup)

const thread: ChatUiMessage[] = [
  { id: 'u1', role: 'user', content: 'Render the launch poster.' },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Poster rendered and queued for review.',
    modelUsed: 'anthropic/claude-opus-4',
    promptTokens: 1000,
    completionTokens: 200,
    durationMs: 4000,
  },
]

describe('ChatMessages quiet chrome', () => {
  it('exposes the rendered conversation to journeys without role or model metadata', () => {
    const { questions, answers, answerGroup } = CHAT_MESSAGE_SELECTORS
    const { container } = render(<ChatMessages messages={thread} />)
    expect(container.querySelector(questions)?.textContent).toBe(thread[0]!.content)
    expect(container.querySelector(answers)?.textContent).toBe(thread[1]!.content)
    expect(container.querySelector(answers)?.closest(answerGroup)).toBeTruthy()
  })

  it('renders no role labels in quiet mode', () => {
    const { queryByText, getByText } = render(<ChatMessages messages={thread} chrome="quiet" />)
    expect(queryByText('User')).toBeNull()
    expect(queryByText('Agent')).toBeNull()
    expect(getByText('Render the launch poster.').parentElement?.className).toContain('bg-[hsl(var(--foreground))]')
    expect(getByText('Render the launch poster.').parentElement?.className).toContain('text-[hsl(var(--background))]')
    expect(getByText('Poster rendered and queued for review.').closest('.agent-app-message-copy')?.className).toContain('text-[hsl(var(--foreground))]')
  })

  it('renders one hover-revealed meta lane per row, carrying the demoted meta', () => {
    const { getAllByTestId } = render(<ChatMessages messages={thread} chrome="quiet" />)
    const lanes = getAllByTestId('message-meta-lane')
    expect(lanes).toHaveLength(thread.length)

    // Zero layout shift: the lane always reserves its fixed height and reveals
    // on row hover via opacity, never by mounting/unmounting.
    for (const lane of lanes) {
      expect(lane.className).toContain('h-[18px]')
      expect(lane.className).toContain('opacity-0')
      expect(lane.className).toContain('group-hover:opacity-100')
    }

    // The user lane carries only the copy affordance; the assistant lane
    // demotes the model/tok-s/cost meta that labeled mode shows up top.
    expect(lanes[0]?.textContent).not.toContain('anthropic/claude-opus-4')
    expect(lanes[1]?.textContent).toContain('anthropic/claude-opus-4')
    expect(lanes[1]?.textContent).toContain('50 tok/s')
  })

  it('keeps on-demand controls next to Copy on their own replies', () => {
    const open = vi.fn()
    const messages: ChatUiMessage[] = [...thread, { id: 'a2', role: 'assistant', content: 'A revision is ready.' }]
    const actions = (message: ChatUiMessage) => (
      <button onClick={() => open(message.id)} aria-label="View sources" />
    )
    const { rerender } = render(<ChatMessages messages={messages} chrome="quiet" renderAssistantActions={actions} />)
    const controls = screen.getAllByRole('button', { name: 'View sources' })
    expect(controls).toHaveLength(2)
    // Copy (Brand's button with its screen-reader status line) comes first, then the reply's actions.
    const lane = controls[1]!.parentElement!
    const laneButtons = [...lane.querySelectorAll('button')]
    expect(laneButtons.map((button) => button.getAttribute('aria-label'))).toEqual(['Copy message', 'View sources'])
    fireEvent.click(controls[1]!)
    expect(open).toHaveBeenCalledExactlyOnceWith('a2')
    rerender(<ChatMessages messages={messages} renderAssistantActions={actions} />)
    expect(screen.queryByRole('button', { name: 'View sources' })).toBeNull()
  })

  it('copies the message text to the clipboard from the lane button', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(<ChatMessages messages={thread} chrome="quiet" />)
    const copyButtons = screen.getAllByLabelText('Copy message')
    expect(copyButtons).toHaveLength(thread.length)

    fireEvent.click(copyButtons[0] as HTMLElement)
    expect(writeText).toHaveBeenCalledExactlyOnceWith('Render the launch poster.')

    fireEvent.click(copyButtons[1] as HTMLElement)
    expect(writeText).toHaveBeenLastCalledWith('Poster rendered and queued for review.')
  })

  it('keeps labels and actions in labeled chrome with inverse user text', () => {
    const { getByText, queryByTestId, queryByLabelText } = render(
      <ChatMessages messages={thread} />,
    )
    expect(getByText('User')).toBeTruthy()
    expect(getByText('Agent')).toBeTruthy()
    // The labeled meta line still carries the model id up top.
    expect(getByText('anthropic/claude-opus-4')).toBeTruthy()
    // No quiet-only affordances leak into the default.
    expect(queryByTestId('message-meta-lane')).toBeNull()
    expect(queryByLabelText('Copy message')).toBeNull()
    const userBubble = getByText('Render the launch poster.').parentElement
    expect(userBubble?.className).toContain('bg-[hsl(var(--foreground))]')
    expect(userBubble?.className).toContain('text-[hsl(var(--background))]')
    expect(userBubble?.className).toContain('rounded-tr-md')
    const assistantCopy = getByText('Poster rendered and queued for review.').closest('.agent-app-message-copy')
    expect(assistantCopy?.className).toContain('bg-transparent')
    expect(assistantCopy?.className).toContain('text-[hsl(var(--foreground))]')
  })
})

describe('ChatMessages transcript viewport', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('lands on the newest text, yields through a late resize and resumes for a new send', () => {
    let resize = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe() {}
      disconnect() {}
    })
    const view = (loading: boolean) => <div data-testid="viewport" style={{ overflowY: 'auto' }}>
      <div role="log"><ChatMessages chrome="quiet" loading={loading} messages={thread} /></div>
    </div>
    const host = document.createElement('div')
    document.body.appendChild(host)
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    const { rerender } = render(view(false), { container: host })
    const viewport = screen.getByTestId('viewport')
    expect(viewport.scrollTop).toBe(900)
    expect(host.scrollTop).toBe(0)
    fireEvent.wheel(viewport, { deltaY: -200 })
    viewport.scrollTop = 600
    fireEvent.scroll(viewport)
    height.mockReturnValue(1000)
    resize()
    expect(viewport.scrollTop).toBe(600)
    rerender(view(true))
    expect(viewport.scrollTop).toBe(1000)
    fireEvent.wheel(viewport, { deltaY: -200 })
    viewport.scrollTop = 750
    fireEvent.scroll(viewport)
    rerender(view(false))
    expect(viewport.scrollTop).toBe(750)
  })
  it('uses a single explicit controller and does not capture a static preview', () => {
    const observe = vi.fn()
    vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect() {} })
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    function Embedded() {
      const scroll = useChatScroll()
      return <div data-testid="owned" ref={scroll.viewportRef} style={{ overflowY: 'auto' }}>
        <div ref={scroll.contentRef}><ChatMessages messages={thread} /></div>
      </div>
    }
    render(<><Embedded />
      <div data-testid="preview" style={{ overflowY: 'auto' }}><ChatMessages messages={thread} followLatest={false} /></div>
    </>)
    expect(screen.getByTestId('owned').scrollTop).toBe(900)
    expect(screen.getByTestId('preview').scrollTop).toBe(0)
    expect(observe).toHaveBeenCalledTimes(2)
  })

})
