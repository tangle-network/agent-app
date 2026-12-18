// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InviteAcceptPage, InviteTokenPage, type InviteAcceptDetails } from '../../src/teams-react'

const ready: InviteAcceptDetails = {
  status: 'pending', inviteEmail: 'reader@example.test', currentUserEmail: 'reader@example.test',
  workspaceName: 'Boardwalk Renovation',
}
const otherAccount = { ...ready, currentUserEmail: 'other@example.test' }
const button = (name: string) => screen.getByRole('button', { name })
const post = vi.fn<typeof fetch>()
const navigate = vi.fn<(path: string) => Promise<void>>()
const invite = { token: 'first', details: ready, navigate }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  vi.stubGlobal('fetch', post.mockReset())
  navigate.mockReset().mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('a confirmed invitation and opening its workspace are separate operations', () => {
  it.each([
    { appPath: undefined, destination: '/app/boardwalk' },
    { appPath: (id?: string) => id ? `/app?workspace=${id}` : '/app', destination: '/app?workspace=boardwalk' },
  ])('retries only the original destination $destination after a router rejection', async ({ appPath, destination }) => {
    post.mockResolvedValueOnce(Response.json({ success: true, workspaceId: 'boardwalk' }))
    navigate.mockRejectedValueOnce(new Error('internal routing error'))
    render(<InviteTokenPage {...invite} appPath={appPath} />)
    fireEvent.click(button('Accept invitation'))
    expect((await screen.findByRole('alert')).textContent).toMatch(/workspace/i)
    expect(screen.queryByText('Accept invitation')).toBeNull()
    expect(screen.getByText('Boardwalk Renovation')).toBeTruthy()
    fireEvent.click(button('Open workspace'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(navigate.mock.calls).toEqual([[destination], [destination]])
    expect(post.mock.calls).toEqual([['/api/invites/accept', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'first' }),
    }]])
  })

  it('does not guess the destination when a direct host confirms membership without a workspace ID', async () => {
    const accept = vi.fn(async () => {})
    const open = vi.fn()
    render(<InviteAcceptPage details={ready} onAccept={accept} onNavigate={open} />)
    fireEvent.click(button('Accept invitation'))
    const retry = await screen.findByRole('button', { name: 'Open workspace' })
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(retry)
    await waitFor(() => expect(open.mock.calls[0]?.[0]).toEqual({ kind: 'open-app' }))
    expect(accept).toHaveBeenCalledTimes(1)
  })

  it.each([null, {}, { workspaceId: '  ' }, { workspaceId: 7 }, { workspaceId: 'blocked', success: false },
    { workspaceId: 'blocked', error: 'Denied' }])('does not infer a successful membership from a malformed HTTP 200 %#', async body => {
    post.mockResolvedValueOnce(Response.json(body))
    render(<InviteTokenPage {...invite} />)
    fireEvent.click(button('Accept invitation'))
    expect((await screen.findByRole('alert')).textContent).toBeTruthy()
    expect(screen.queryByText('Invitation accepted')).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('keeps a refused request retryable, without claiming it joined', async () => {
    post.mockResolvedValueOnce(Response.json({ error: 'Expired invitation' }, { status: 403 }))
    render(<InviteTokenPage {...invite} />)
    fireEvent.click(button('Accept invitation'))
    expect((await screen.findByRole('alert')).textContent).toBe('Expired invitation')
    expect(button('Accept invitation').hasAttribute('disabled')).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
  })

  it.each([{ token: 'replacement', details: ready }, { token: 'first', details: otherAccount }])(
    'ignores a late membership receipt after the token or account changes %#', async next => {
      const response = deferred<Response>()
      post.mockReturnValueOnce(response.promise)
      const { rerender } = render(<InviteTokenPage {...invite} />)
      fireEvent.click(button('Accept invitation'))
      expect(button('Accepting…').hasAttribute('disabled')).toBe(true)
      const blockedDismissal = button('Not now').hasAttribute('disabled')
      rerender(<InviteTokenPage {...next} navigate={navigate} />)
      await act(async () => response.resolve(Response.json({ workspaceId: 'old' })))
      expect(navigate).not.toHaveBeenCalled()
      expect(button(next.details === ready ? 'Accept invitation' : 'Switch account')).toBeTruthy()
      expect(blockedDismissal).toBe(true)
      expect(post).toHaveBeenCalledTimes(1)
    })

  it('invalidates an in-flight host workspace selection before another account can inherit it', async () => {
    const selecting = deferred<void>()
    const onNavigate = vi.fn(async (_target: unknown, signal?: AbortSignal) => {
      await selecting.promise
      if (!signal?.aborted) await navigate('/old')
    })
    const host = { onAccept: async () => ({ workspaceId: 'old' }), onNavigate }
    const { rerender } = render(<InviteAcceptPage {...host} details={ready} />)
    fireEvent.click(button('Accept invitation'))
    await screen.findByRole('button', { name: 'Opening…' })
    expect(onNavigate.mock.calls[0]?.[0]).toEqual({ kind: 'open-app', workspaceId: 'old' })
    rerender(<InviteAcceptPage {...host} details={otherAccount} />)
    await act(async () => selecting.resolve())
    expect(navigate).not.toHaveBeenCalled()
    expect(button('Switch account')).toBeTruthy()
  })
})

describe('account choice belongs to the product', () => {
  it('preserves the sign-in and custom signup destinations', async () => {
    render(<InviteTokenPage {...invite} details={{ ...ready, currentUserEmail: null }} signUpPath="/signup" />)
    fireEvent.click(button('Sign in'))
    await waitFor(() => expect(button('Create account').hasAttribute('disabled')).toBe(false))
    fireEvent.click(button('Create account'))
    await waitFor(() => expect(navigate.mock.calls).toEqual([
      ['/login?redirect=/invite/first'], ['/signup?redirect=/invite/first'],
    ]))
    expect(post).not.toHaveBeenCalled()
  })

  it('does not continue after a refused sign-out, then follows the original return path on success', async () => {
    post.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response(null, { status: 204 }))
    render(<InviteTokenPage {...invite} details={otherAccount} />)
    fireEvent.click(button('Switch account'))
    await screen.findByText(/couldn’t switch accounts/i)
    expect(navigate).not.toHaveBeenCalled()
    fireEvent.click(button('Switch account'))
    await waitFor(() => expect(navigate.mock.calls).toEqual([['/login?redirect=%2Finvite%2Ffirst']]))
    expect(post.mock.calls.map(([path]) => path)).toEqual(['/api/auth/sign-out', '/api/auth/sign-out'])
  })

  it('does not redirect after a stale sign-out even if the transport ignores cancellation', async () => {
    const response = deferred<Response>()
    post.mockReturnValueOnce(response.promise)
    const { rerender } = render(<InviteTokenPage {...invite} details={otherAccount} />)
    fireEvent.click(button('Switch account'))
    rerender(<InviteTokenPage {...invite} token="replacement" />)
    await act(async () => response.resolve(new Response(null, { status: 204 })))
    expect(post.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('uses an explicit chooser without signing out the current account', async () => {
    render(<InviteTokenPage {...invite} details={otherAccount} switchAccountPath={back => '/choose?next=' + encodeURIComponent(back)} />)
    fireEvent.click(button('Switch account'))
    await waitFor(() => expect(navigate.mock.calls).toEqual([['/choose?next=%2Finvite%2Ffirst']]))
    expect(post).not.toHaveBeenCalled()
  })
})
