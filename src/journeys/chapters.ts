import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { probeSeconds, srtTime } from './video.js'

/** Times are integer milliseconds on this retained clip, after any edits. */
export interface JourneyChapter {
  id: string
  atMs: number
  caption: string
  /** A retained file relative to the review folder, optionally with a fragment. */
  href: string
}

export interface JourneyClip {
  file: string
  /** Use composite when a single edit combines devices. */
  device: 'desktop' | 'phone' | 'composite'
  /** Absolute path supplied by the recorder only. Never copied into the manifest. */
  original?: string
  chapters: readonly JourneyChapter[]
}

type Interval = { startMs: number; endMs: number }
export interface JourneyChapters {
  version: 1
  durationMs: number
  clips: (Pick<JourneyClip, 'file' | 'device'> & Interval & {
    durationMs: number
    sha256: string
    originalSha256?: string
  })[]
  chapters: (JourneyChapter & Interval & { clipIndex: number; sourceSha256: string })[]
  /** Digest of the ordered, measured timeline, including proof links and captions. */
  sha256: string
}

type CheckLink = (href: string) => boolean | Promise<boolean>
const segment = /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/
const safePath = (path: string) => path.split('/').every(part => segment.test(part))

async function retained(root: string, path: string) {
  if (!safePath(path)) throw new Error('Use a relative path inside the review folder')
  const file = join(root, path)
  if (await realpath(file) !== file) throw new Error('A review file cannot be a symbolic link')
  return file
}

async function fileDigest(file: string) {
  const info = await stat(file)
  if (!info.isFile() || !info.size) throw new Error('Expected a retained, nonempty file')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function seal(body: Omit<JourneyChapters, 'sha256'>): JourneyChapters {
  return { ...body, sha256: createHash('sha256').update(JSON.stringify(body)).digest('hex') }
}

/**
 * Follow the supplied recording order. Each clip has an independent media clock.
 * The host can check rendered anchors, including app-specific fragment routes.
 */
export async function buildJourneyChapters(root: string, recordings: readonly JourneyClip[], checkLink?: CheckLink): Promise<JourneyChapters> {
  if (!recordings.length) throw new Error('Provide at least one recording')
  const folder = await realpath(root)
  const ids = new Set<string>()
  const files = new Set<string>()
  const sources = new Map<string, string>()
  const clips: JourneyChapters['clips'] = []
  const chapters: JourneyChapters['chapters'] = []
  let durationMs = 0
  for (const { file, device, original, chapters: points } of recordings) {
    if (!/\.(mp4|webm)$/i.test(file) || !['desktop', 'phone', 'composite'].includes(device) || !points.length) {
      throw new Error('Each recording needs a device, an MP4 or WebM file and at least one chapter')
    }
    if (files.has(file)) throw new Error('Group chapters from the same recording into one clip')
    files.add(file)
    const path = await retained(folder, file)
    const sha256 = await fileDigest(path)
    const length = Math.round(probeSeconds(path, /\.mp4$/i.test(file) ? 'mov' : 'matroska') * 1000)
    const endMs = durationMs + length
    if (!Number.isSafeInteger(endMs) || length <= 0) throw new Error('Invalid recording duration')
    const clipIndex = clips.length
    if (original !== undefined && !isAbsolute(original)) throw new Error('Use the private capture’s absolute path')
    clips.push({
      file, device, startMs: durationMs, endMs, durationMs: length, sha256,
      ...(original ? { originalSha256: await fileDigest(original) } : {}),
    })
    for (const [i, { id, caption, atMs, href }] of points.entries()) {
      const until = points[i + 1]?.atMs ?? length
      if (!Number.isSafeInteger(atMs) || atMs < 0 || atMs >= until || atMs >= length) {
        throw new Error('Use strictly increasing millisecond offsets inside each clip')
      }
      if (typeof id !== 'string' || !segment.test(id) || ids.has(id) || ['NOTE', 'STYLE', 'REGION'].includes(id)
          || !caption.trim() || /[\p{Cc}\u2028\u2029]/u.test(caption)) {
        throw new Error('Use unique chapter IDs and nonempty, single-line captions')
      }
      ids.add(id)
      const [source, fragment, extra] = href.split('#')
      if (!source || extra !== undefined || (fragment !== undefined && !safePath(fragment))) throw new Error('Invalid proof link')
      if (!sources.has(source)) sources.set(source, await fileDigest(await retained(folder, source)))
      if (checkLink && !await checkLink(href)) throw new Error('Proof link did not resolve for ' + id)
      chapters.push({
        id, caption, atMs, href, clipIndex, startMs: durationMs + atMs, endMs: durationMs + until,
        sourceSha256: sources.get(source)!,
      })
    }
    durationMs = endMs
  }
  return seal({ version: 1, durationMs, clips, chapters })
}

/**
 * Recheck distributed clips and linked evidence. The manifest cannot request
 * private paths. Only the local recorder can provide those for comparison.
 */
export async function verifyJourneyChapters(
  root: string, manifest: JourneyChapters, originals?: ReadonlyMap<string, string>, checkLink?: CheckLink,
): Promise<{ verifiedOriginals: number; unverifiedOriginals: number }> {
  const inputs = manifest.clips.map(({ file, device }) => ({ file, device, chapters: [] as JourneyChapter[] }))
  for (const { id, caption, atMs, href, clipIndex } of manifest.chapters) {
    if (!Number.isSafeInteger(clipIndex) || !inputs[clipIndex]) throw new Error('Unknown recording')
    inputs[clipIndex].chapters.push({ id, caption, atMs, href })
  }
  const { version, durationMs, clips, chapters } = await buildJourneyChapters(root, inputs, checkLink)
  let verifiedOriginals = 0
  let unverifiedOriginals = 0
  for (const [i, clip] of clips.entries()) {
    const saved = manifest.clips[i]!.originalSha256
    if (saved === undefined) continue
    if (!/^[a-f0-9]{64}$/.test(saved)) throw new Error('Invalid original digest')
    clip.originalSha256 = saved
    const path = originals?.get(clip.file)
    if (path === undefined) unverifiedOriginals++
    else {
      if (!isAbsolute(path) || await fileDigest(path) !== saved) throw new Error('Original recording changed')
      verifiedOriginals++
    }
  }
  if (originals && verifiedOriginals !== originals.size) throw new Error('Unexpected original recording')
  if (!isDeepStrictEqual(manifest, seal({ version, durationMs, clips, chapters }))) throw new Error('Journey evidence changed')
  return { verifiedOriginals, unverifiedOriginals }
}

/** Half-open intervals never attribute a gap or a new clip to the previous record. */
export function journeyChapterAt(manifest: JourneyChapters, elapsedMs: number) {
  return manifest.chapters.find(cue => elapsedMs >= cue.startMs && elapsedMs < cue.endMs) ?? null
}

/** A WebVTT chapters track for the whole timeline, or one clip on its own clock. */
export function journeyChapterVtt(manifest: JourneyChapters, clipIndex?: number): string {
  const start = clipIndex === undefined ? 0 : manifest.clips[clipIndex]?.startMs
  if (start === undefined) throw new Error('Unknown recording')
  const clock = (ms: number) => srtTime((ms - start) / 1000).replace(',', '.')
  let text = 'WEBVTT\n\n'
  for (const cue of manifest.chapters) {
    if (clipIndex !== undefined && cue.clipIndex !== clipIndex) continue
    const label = cue.caption.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    text += cue.id + '\n' + clock(cue.startMs) + ' --> ' + clock(cue.endMs) + '\n' + label + '\n\n'
  }
  return text
}
