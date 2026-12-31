import { describe, expect, it } from 'vitest'
import { isBlockedFetchHostname } from '../../src/web/fetch-guard'

describe('isBlockedFetchHostname', () => {
  it.each([
    'example.org', 'EXAMPLE.org', 'example.org.', 'xn--bcher-kva.example',
    'internal.example.org', 'localhost.example.org', 'local.example.org', '10.example.org', '192.168.example.org',
    '93.184.216.34', '9.255.255.255', '11.0.0.1', '100.63.255.255', '100.128.0.1', '126.0.0.1', '128.0.0.1', '169.253.0.1', '169.255.0.1',
    '172.15.0.1', '172.32.0.1', '192.0.1.1', '192.1.0.1', '192.167.0.1', '192.169.0.1', '198.17.0.1', '198.20.0.1', '223.255.255.255',
  ])('allows %s', (host) => {
    expect(isBlockedFetchHostname(host)).toBe(false)
  })

  it.each([
    'localhost', 'LOCALHOST', 'localhost.', 'localhost..', 'app.localhost', 'printer.local', 'printer.local.', 'db.internal', 'db.internal.',
    '0.0.0.0', '10.0.0.1', '10.0.0.1.', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.0.0.1.', '169.254.0.1', '172.16.0.1', '172.31.255.254',
    '192.0.0.1', '192.168.0.1', '198.18.0.1', '198.19.255.254', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
    'example.org..', '93.184.216.34..', '100.64.1..', '0xc6120001..', '10.0.0.1..',
    '127.1', '2130706433', '0x7f000001', '0177.0.0.1',
    '::1', '[::1]', '::ffff:127.0.0.1', '[::ffff:7f00:1]', 'fd00::1', '2606:4700::1111',
    '', 'not a host',
  ])('refuses %j', (host) => {
    expect(isBlockedFetchHostname(host)).toBe(true)
  })
})
