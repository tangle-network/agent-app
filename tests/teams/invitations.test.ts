import { describe, it, expect } from 'vitest'
import {
  INVITATION_EXPIRY_DAYS,
  generateInvitationToken,
  getInvitationExpiresAt,
  inviteUrlForToken,
  isInvitationEmail,
  normalizeInvitationEmail,
  parseInvitationPermission,
} from '../../src/teams/invitations'

describe('invitation pure helpers', () => {
  it('normalizes email (trim + lowercase)', () => {
    expect(normalizeInvitationEmail('  Foo@Example.COM ')).toBe('foo@example.com')
  })

  it('accepts only an address an invitation can be delivered to', () => {
    for (const ok of ['name@example.com', ' First.Last@sub.example.co.uk ', 'a+tag@example.org']) expect(isInvitationEmail(ok)).toBe(true)
    for (const bad of ['', 'founder', 'founder@', 'founder@example', '@example.com', 'a b@example.com', 'a@@example.com', 'a@company.c']) {
      expect(isInvitationEmail(bad)).toBe(false)
    }
  })

  it('parses only assignable permissions (never owner)', () => {
    expect(parseInvitationPermission('admin')).toBe('admin')
    expect(parseInvitationPermission('editor')).toBe('editor')
    expect(parseInvitationPermission('viewer')).toBe('viewer')
    expect(parseInvitationPermission('owner')).toBeNull()
    expect(parseInvitationPermission(undefined)).toBeNull()
    expect(parseInvitationPermission('garbage')).toBeNull()
  })

  it('mints inv_-prefixed, url-safe, unique tokens', () => {
    const a = generateInvitationToken()
    const b = generateInvitationToken()
    expect(a).toMatch(/^inv_[A-Za-z0-9_-]+$/)
    expect(a.length).toBeGreaterThan(20)
    expect(a).not.toBe(b)
  })

  it('expires INVITATION_EXPIRY_DAYS in the future', () => {
    const now = new Date('2026-01-01T00:00:00.000Z')
    expect(getInvitationExpiresAt(now).getTime() - now.getTime()).toBe(
      INVITATION_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    )
  })

  it('builds the invite url with a trimmed origin and encoded token', () => {
    expect(inviteUrlForToken('https://app.example.com/', 'inv_abc')).toBe(
      'https://app.example.com/invite/inv_abc',
    )
  })
})
