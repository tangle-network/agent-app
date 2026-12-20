import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as video from '../../src/journeys/video'
import { buildJourneyChapters, journeyChapterAt, journeyChapterVtt, verifyJourneyChapters, type JourneyClip } from '../../src/journeys/index'

const hash = (source: string) => createHash('sha256').update(source).digest('hex')
const page = '<section class="thread" id="first">Opens</section><article id="return">Returns</article>'
const first = { atMs: 0, id: 'open', caption: 'Open the saved conversation', href: 'proof.html#first' }
let dir: string
let root: string
let raw: string
let clips: JourneyClip[]
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chapters-'))
  root = join(dir, 'review')
  raw = join(dir, 'private.webm')
  mkdirSync(join(root, 'media'), { recursive: true })
  writeFileSync(raw, 'private capture')
  writeFileSync(join(root, 'media/desk.mp4'), 'desktop')
  writeFileSync(join(root, 'media/mobile.webm'), 'phone')
  writeFileSync(join(root, 'proof.html'), page)
  writeFileSync(join(root, 'receipt.json'), '{"committed":true}')
  vi.spyOn(video, 'probeSeconds').mockImplementation(file => file.endsWith('.mp4') ? 2.125 : 1.5)
  clips = [
    { file: 'media/desk.mp4', original: raw, device: 'desktop', chapters: [
      first, { id: 'read', atMs: 1100, caption: 'Read A & B <saved>', href: 'receipt.json' },
    ] },
    { file: 'media/mobile.webm', device: 'phone', chapters: [
      { id: 'resume', atMs: 0, caption: 'Resume on phone', href: 'proof.html#return' },
    ] },
  ]
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('uses measured media time across devices, leaves gaps empty and resolves a cut to the next record', async () => {
  const result = await buildJourneyChapters(root, clips)
  expect(result.durationMs).toBe(3625)
  expect(result.clips[0]).toMatchObject({ sha256: hash('desktop'), originalSha256: hash('private capture'), durationMs: 2125 })
  expect(result.clips[1]).toMatchObject({ startMs: 2125, device: 'phone', sha256: hash('phone') })
  expect(result.chapters[2]).toMatchObject({ clipIndex: 1, atMs: 0, startMs: 2125, endMs: 3625, sourceSha256: hash(page) })
  expect(JSON.stringify(result)).not.toContain('private')
  expect([-1, 0, 1099.9, 1100, 2124, 2125, 3624.9, 3625, NaN].map(ms => journeyChapterAt(result, ms)?.id ?? null))
    .toEqual([null, 'open', 'open', 'read', 'read', 'resume', 'resume', null, null])
  expect(journeyChapterAt(result, 2125)?.href).toBe('proof.html#return')
  expect(journeyChapterVtt(result)).toContain('00:00:01.100 --> 00:00:02.125\nRead A &amp; B &lt;saved&gt;')
  expect(journeyChapterVtt(result, 1)).toBe('WEBVTT\n\nresume\n00:00:00.000 --> 00:00:01.500\nResume on phone\n\n')
  const gap = await buildJourneyChapters(root, [clips[0]!, { ...clips[1]!, chapters: [{ ...clips[1]!.chapters[0]!, atMs: 300 }] }])
  expect(journeyChapterAt(gap, 2125)).toBeNull()
  expect(journeyChapterAt(gap, 2425)?.id).toBe('resume')
})

it('rechecks archived files and optional private originals without disclosing their locations', async () => {
  const manifest = JSON.parse(JSON.stringify(await buildJourneyChapters(root, clips)))
  expect(await verifyJourneyChapters(root, manifest, new Map([[clips[0]!.file, raw]])))
    .toEqual({ verifiedOriginals: 1, unverifiedOriginals: 0 })
  writeFileSync(raw, 'different original')
  await expect(verifyJourneyChapters(root, manifest, new Map([[clips[0]!.file, raw]]))).rejects.toThrow()
  rmSync(raw)
  expect(await verifyJourneyChapters(root, manifest)).toEqual({ verifiedOriginals: 0, unverifiedOriginals: 1 })
  const relinked = structuredClone(manifest)
  relinked.chapters[0].href = 'proof.html#return'
  await expect(verifyJourneyChapters(root, relinked)).rejects.toThrow()
  const changedTime = structuredClone(manifest)
  changedTime.chapters[0].endMs++
  await expect(verifyJourneyChapters(root, changedTime)).rejects.toThrow()
  await expect(verifyJourneyChapters(root, manifest, undefined, () => false)).rejects.toThrow()
  writeFileSync(join(root, 'proof.html'), page + 'changed')
  await expect(verifyJourneyChapters(root, manifest)).rejects.toThrow()
  writeFileSync(join(root, 'proof.html'), page)
  writeFileSync(join(root, 'media/mobile.webm'), 'different recording of equal length')
  await expect(verifyJourneyChapters(root, manifest)).rejects.toThrow()
  rmSync(join(root, 'media/mobile.webm'))
  await expect(verifyJourneyChapters(root, manifest)).rejects.toThrow()
})

it('rejects unsafe or ambiguous clips, links, missing anchors, caption injection and invalid times', async () => {
  const one = (chapter: Partial<typeof first>) => buildJourneyChapters(root, [{ ...clips[0]!, chapters: [{ ...first, ...chapter }] }])
  symlinkSync(dir, join(root, 'outside'))
  symlinkSync(raw, join(root, 'alias.webm'))
  for (const file of ['../private.webm', 'outside/private.webm', 'alias.webm', 'file:///clip.mp4', 'media/desk.mp4?x', 'receipt.json']) {
    await expect(buildJourneyChapters(root, [{ ...clips[0]!, file }])).rejects.toThrow()
  }
  const routed = (href: string) => buildJourneyChapters(root, [{ ...clips[0]!, chapters: [{ ...first, href }] }],
    target => target === 'proof.html#project/may/02')
  await expect(routed('proof.html#project/may/02')).resolves.toMatchObject({ durationMs: 2125 })
  await expect(routed('proof.html#absent')).rejects.toThrow()
  for (const href of ['javascript:open()', '//x/y', 'https://example.test', 'a\\b', '../private.webm', 'receipt.json?key=x',
    'a/%2e%2e/proof.html', 'missing.html', 'proof.html#../receipt', 'proof.html#', 'proof.html#x#y']) {
    await expect(one({ href })).rejects.toThrow()
  }
  for (const atMs of [-1, 0.5, NaN, 2125]) await expect(one({ atMs })).rejects.toThrow()
  await expect(one({ id: 'NOTE' })).rejects.toThrow()
  await expect(one({ caption: 'line\n\nnext' })).rejects.toThrow()
  await expect(buildJourneyChapters(root, [])).rejects.toThrow()
  await expect(buildJourneyChapters(root, [{ ...clips[0]!, chapters: [] }])).rejects.toThrow()
  await expect(buildJourneyChapters(root, [{ ...clips[0]!, chapters: [first, { ...first, id: 'second' }] }])).rejects.toThrow()
  await expect(buildJourneyChapters(root, [clips[0]!, { ...clips[1]!, chapters: [first] }])).rejects.toThrow()
  await expect(buildJourneyChapters(root, [clips[0]!, { ...clips[1]!, file: clips[0]!.file }])).rejects.toThrow()
})

it('keeps the supplied visit order and exact boundaries across a long campaign', async () => {
  const inputs = Array.from({ length: 108 }, (_, index): JourneyClip => {
    const file = 'media/visit-' + (108 - index) + (index % 2 ? '.webm' : '.mp4')
    writeFileSync(join(root, file), 'capture ' + index)
    return { file, device: index % 2 ? 'phone' : 'desktop', chapters: [
      { ...first, id: 'visit-' + index },
      { ...first, id: 'reply-' + index, href: 'proof.html#return', atMs: 1000 },
    ] }
  })
  const m = await buildJourneyChapters(root, inputs)
  expect(m.durationMs).toBe(54 * (2125 + 1500))
  expect(m.clips.map(c => c.file)).toEqual(inputs.map(clip => clip.file))
  for (const [i, clip] of m.clips.entries()) {
    expect(journeyChapterAt(m, clip.startMs)?.id).toBe('visit-' + i)
    expect(journeyChapterAt(m, clip.endMs - 1)?.id).toBe('reply-' + i)
  }
})
