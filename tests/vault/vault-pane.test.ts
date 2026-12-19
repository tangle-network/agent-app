// @vitest-environment jsdom
/**
 * The VaultPane mechanism, exercised against a FAKE VaultDataPort. The
 * dirty-guard + pending-nav state machine is the highest-regression logic here:
 * opening another file while the current one has unsaved edits must PROMPT (not
 * silently switch), discard must load the pending file, save must clear dirty,
 * and the rich↔source switch must recompute dirtiness against the saved content
 * through the injected codec. create/delete must call the port. With
 * canWrite=false every write affordance is hidden.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, createRef, useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { VaultPane } from '../../src/vault/VaultPane'
import type {
  VaultDataPort,
  VaultFile,
  VaultPaneHandle,
  VaultMarkdownCodec,
  VaultTreeNode,
  VaultTreeRenderProps,
  VaultArtifactRenderProps,
  VaultDockRenderProps,
} from '../../src/vault/contracts'

afterEach(cleanup)

const TREE: VaultTreeNode[] = [
  { name: 'a.md', path: 'a.md', type: 'file' },
  { name: 'b.md', path: 'b.md', type: 'file' },
  {
    name: 'folder',
    path: 'folder',
    type: 'directory',
    children: [{ name: 'c.md', path: 'folder/c.md', type: 'file' }],
  },
]

function fakePort(overrides: Partial<VaultDataPort> = {}): VaultDataPort {
  const files: Record<string, string> = {
    'a.md': '---\ntitle: A\n---\nbody A',
    'b.md': '---\ntitle: B\n---\nbody B',
    'folder/c.md': 'plain C',
  }
  return {
    listTree: vi.fn(async () => TREE),
    readFile: vi.fn(async (path: string): Promise<VaultFile> => ({ path, content: files[path] ?? '' })),
    writeFile: vi.fn(async (path: string, content: string) => { files[path] = content }),
    createFile: vi.fn(async (path: string): Promise<string> => { files[path] = ''; return path }),
    deleteFile: vi.fn(async (path: string) => { delete files[path] }),
    ...overrides,
  }
}

/**
 * A frontmatter-aware codec. parse() strips the `---…---` block; serialize()
 * re-adds it. The round trip is lossless for unchanged content, so switching
 * rich↔source on a pristine file must NOT mark it dirty — exactly the invariant
 * the mode-switch logic must hold.
 */
const fmCodec: VaultMarkdownCodec = {
  parse: (raw) => {
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw)
    return m ? { fm: m[1], body: m[2] } : { fm: '', body: raw }
  },
  serialize: (parts) => {
    const p = parts as { fm: string; body: string }
    return p.fm ? `---\n${p.fm}\n---\n${p.body}` : p.body
  },
}

function renderTree(props: VaultTreeRenderProps) {
  function walk(nodes: VaultTreeNode[]): ReturnType<typeof createElement>[] {
    return nodes.flatMap((n) => {
      const self = createElement(
        'button',
        {
          key: n.path,
          type: 'button',
          'data-testid': `tree-${n.path}`,
          'data-selected': props.selectedPath === n.path ? 'true' : 'false',
          onClick: () => props.onSelect(n.path),
        },
        n.name,
      )
      return n.children ? [self, ...walk(n.children)] : [self]
    })
  }
  return createElement('div', { 'data-testid': 'tree' }, ...walk([props.root]))
}

function renderArtifact(props: VaultArtifactRenderProps) {
  return createElement(
    'div',
    { 'data-testid': 'artifact', 'data-path': props.file?.path ?? '' },
    props.file ? props.file.content : 'empty',
  )
}

function mount(extra: Partial<Parameters<typeof VaultPane>[0]> = {}) {
  const port = (extra.port as VaultDataPort) ?? fakePort()
  const paneRef = createRef<VaultPaneHandle>()
  const utils = render(
    createElement(VaultPane, {
      port,
      renderTree,
      renderArtifact,
      codec: fmCodec,
      ...extra,
      ref: paneRef,
    }),
  )
  return { port, paneRef, ...utils }
}

async function openFile(path: string) {
  const node = await screen.findByTestId(`tree-${path}`)
  fireEvent.click(node)
  await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe(path))
  // VaultPane renders the selected file, then a follow-up effect initializes
  // editor drafts and resets mode/dirty state for that file. Let that effect
  // flush before tests interact with the source/rich toggle; otherwise the
  // reset can race the click and flip Source back to Rich under suite load.
  await act(async () => {})
}

async function typeSource(text: string) {
  // Await the source-editor re-render: the preceding "Edit as source" click
  // toggles modes, and under full-suite load that re-render lags a sync query
  // (getByLabelText) — findByLabelText retries until the textarea mounts.
  fireEvent.change(await screen.findByLabelText('Source editor'), { target: { value: text } })
}

/** The selected path as the toolbar shows it — stable across rich/source modes. */
function currentPath(): string | null {
  return document.querySelector('[data-vault-path]')?.textContent ?? null
}

/** A renderArtifact that surfaces the rich-editing seam as testable buttons —
 *  the way a product wires its WYSIWYG editor (e.g. FileArtifactPane.editor). */
function richArtifact(props: VaultArtifactRenderProps) {
  return createElement(
    'div',
    {
      'data-testid': 'rich-artifact',
      'data-mode': props.mode,
      'data-dirty': String(props.dirty),
      'data-canwrite': String(props.canWrite),
      'data-body': (props.richDraft as { body?: string })?.body ?? '',
    },
    createElement('button', { 'data-testid': 'rich-edit', onClick: () => props.onRichChange({ fm: '', body: 'EDITED' }) }, 'edit'),
    createElement('button', { 'data-testid': 'rich-save', onClick: () => props.onSave() }, 'save'),
  )
}

describe('VaultPane — rich-editing seam', () => {
  it('exposes mode + draft + onRichChange + onSave so a product can host a WYSIWYG editor', async () => {
    const { port } = mount({ renderArtifact: richArtifact })
    fireEvent.click(await screen.findByTestId('tree-a.md'))
    const art = await screen.findByTestId('rich-artifact')
    expect(art.getAttribute('data-mode')).toBe('rich')
    expect(art.getAttribute('data-canwrite')).toBe('true')
    // Wait for the file load to FULLY settle (the codec-parsed draft is present)
    // before editing. The load runs as two effects — readFile, then the process
    // effect that sets savedContentRef + clears dirty — and editing before the
    // second flushes lets its setIsDirty(false) clobber the edit's dirty=true.
    await waitFor(() => expect(screen.getByTestId('rich-artifact').getAttribute('data-body')).toBe('body A'))
    expect(screen.getByTestId('rich-artifact').getAttribute('data-dirty')).toBe('false')
    // the product's rich editor reports an edit through the seam → dirty
    fireEvent.click(screen.getByTestId('rich-edit'))
    await waitFor(() => expect(screen.getByTestId('rich-artifact').getAttribute('data-dirty')).toBe('true'))
    // save persists the serialized draft through the port
    fireEvent.click(screen.getByTestId('rich-save'))
    await waitFor(() => expect(port.writeFile).toHaveBeenCalledWith('a.md', expect.stringContaining('EDITED')))
  })
})

describe('VaultPane — load + selection', () => {
  it('surfaces an initial tree failure, preserves controlled selection, and retries', async () => {
    const error = new Error('list exploded')
    const listTree = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(TREE)
    const onOperationError = vi.fn()
    const onSelectedPathChange = vi.fn()
    const port = fakePort({ listTree })
    mount({ port, selectedPath: 'a.md', onSelectedPathChange, onOperationError })

    await waitFor(() => expect(screen.getByText("Couldn't load Vault")).toBeTruthy())
    expect(screen.getByText('list exploded')).toBeTruthy()
    expect(screen.queryByTestId('tree')).toBeNull()
    expect(onSelectedPathChange).not.toHaveBeenCalled()
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'list',
      phase: 'operation',
      message: 'list exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md'))
    expect(listTree).toHaveBeenCalledTimes(2)
    expect(onSelectedPathChange).not.toHaveBeenCalled()
  })

  it('keeps the last tree visible when a refresh fails and retries the listing', async () => {
    const error = new Error('refresh exploded')
    const listTree = vi.fn()
      .mockResolvedValueOnce(TREE)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(TREE)
    const onOperationError = vi.fn()
    const port = fakePort({ listTree })
    mount({ port, onOperationError })

    expect(await screen.findByTestId('tree-a.md')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Refresh vault'))

    await waitFor(() => expect(screen.getByText('refresh exploded')).toBeTruthy())
    expect(screen.getByTestId('tree-a.md')).toBeTruthy()
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'list',
      phase: 'operation',
      message: 'refresh exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Retry vault refresh' }))

    await waitFor(() => expect(screen.queryByText('refresh exploded')).toBeNull())
    expect(screen.getByTestId('tree-a.md')).toBeTruthy()
    expect(listTree).toHaveBeenCalledTimes(3)
  })

  it('lists the tree on mount and opens a clicked file through the port', async () => {
    const { port } = mount()
    await waitFor(() => expect(port.listTree).toHaveBeenCalled())
    await openFile('a.md')
    expect(port.readFile).toHaveBeenCalledWith('a.md')
    expect(screen.getByTestId('artifact').textContent).toContain('body A')
  })

  it('opens after a tree renderer reuses its initial selection callback', async () => {
    const listTree = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(TREE)
    const port = fakePort({ listTree })
    let capturedOnSelect: VaultTreeRenderProps['onSelect'] | null = null
    const staleCallbackTree = (props: VaultTreeRenderProps) => {
      capturedOnSelect ??= props.onSelect
      function walk(nodes: VaultTreeNode[]): ReturnType<typeof createElement>[] {
        return nodes.flatMap((n) => {
          const self = createElement(
            'button',
            {
              key: n.path,
              type: 'button',
              'data-testid': `tree-${n.path}`,
              onClick: () => capturedOnSelect?.(n.path),
            },
            n.name,
          )
          return n.children ? [self, ...walk(n.children)] : [self]
        })
      }
      return createElement('div', { 'data-testid': 'tree' }, ...walk([props.root]))
    }
    const el = (refreshKey: number) => createElement(VaultPane, {
      port,
      renderTree: staleCallbackTree,
      renderArtifact,
      codec: fmCodec,
      refreshKey,
    })
    const { rerender } = render(el(1))
    await waitFor(() => expect(listTree).toHaveBeenCalledTimes(1))

    rerender(el(2))
    fireEvent.click(await screen.findByTestId('tree-a.md'))

    await waitFor(() => expect(port.readFile).toHaveBeenCalledWith('a.md'))
    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md'))
  })

  it('ignores directory tree selections instead of reading them as files', async () => {
    const readFile = vi.fn(async (path: string): Promise<VaultFile> => ({ path, content: 'folder body' }))
    const port = fakePort({ readFile })
    mount({ port })

    fireEvent.click(await screen.findByTestId('tree-folder'))

    await waitFor(() => expect(port.listTree).toHaveBeenCalled())
    expect(readFile).not.toHaveBeenCalled()
    expect(screen.queryByTestId('artifact')).toBeNull()
  })

  it('clears a controlled selected path that is not a file', async () => {
    const onSelectedPathChange = vi.fn()
    const readFile = vi.fn(async (path: string): Promise<VaultFile> => ({ path, content: 'loose path body' }))
    const port = fakePort({ readFile })
    render(
      createElement(VaultPane, {
        port,
        renderTree,
        renderArtifact,
        codec: fmCodec,
        selectedPath: 'folder',
        onSelectedPathChange,
      }),
    )

    await waitFor(() => expect(onSelectedPathChange).toHaveBeenCalledWith(null))
    expect(readFile).not.toHaveBeenCalled()
    expect(screen.getByTestId('tree-folder').getAttribute('data-selected')).toBe('false')
  })

  it('surfaces read failures instead of falling back to the empty state', async () => {
    const error = new Error('read exploded')
    const readFile = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ path: 'a.md', content: 'recovered A' })
    const port = fakePort({ readFile })
    const onOperationError = vi.fn()
    mount({ port, onOperationError })

    fireEvent.click(await screen.findByTestId('tree-a.md'))
    await waitFor(() => expect(screen.getByText("Couldn't open this file")).toBeTruthy())
    expect(screen.getByText('read exploded')).toBeTruthy()
    expect(screen.queryByText('Open a vault document')).toBeNull()
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'read',
      phase: 'operation',
      path: 'a.md',
      message: 'read exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md'))
    expect(screen.getByTestId('artifact').textContent).toContain('recovered A')
  })

  it('leaves the artifact slot empty with no selection', async () => {
    mount()
    await waitFor(() => expect(screen.getByTestId('tree')).toBeTruthy())
    expect(screen.queryByTestId('artifact')).toBeNull()
  })
})

describe('VaultPane — dirty-guard state machine', () => {
  it('opening another file while dirty PROMPTS and does not switch', async () => {
    const { port } = mount()
    await openFile('a.md')
    // enter source mode and dirty the buffer
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('mutated A')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()

    const readsBefore = (port.readFile as ReturnType<typeof vi.fn>).mock.calls.length
    fireEvent.click(screen.getByTestId('tree-b.md'))

    // discard dialog shown; selection unchanged; no extra read fired
    expect(screen.getByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeTruthy()
    expect(currentPath()).toBe('a.md')
    expect((port.readFile as ReturnType<typeof vi.fn>).mock.calls.length).toBe(readsBefore)
  })

  it('discard loads the pending file', async () => {
    const { port } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('mutated A')

    fireEvent.click(screen.getByTestId('tree-b.md'))
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))

    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('b.md'))
    expect(port.readFile).toHaveBeenCalledWith('b.md')
  })

  it('cancel keeps the current file and the dirty buffer', async () => {
    mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('mutated A')

    fireEvent.click(screen.getByTestId('tree-b.md'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeNull()
    expect(currentPath()).toBe('a.md')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
  })

  it('save writes through the port and clears dirty', async () => {
    const { port } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('mutated A')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
    })

    expect(port.writeFile).toHaveBeenCalledWith('a.md', 'mutated A')
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy())
    // not dirty anymore: opening another file switches without a prompt
    await openFile('b.md')
    expect(screen.queryByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeNull()
  })

  it('surfaces a save failure, preserves the source draft, and retries the current draft', async () => {
    const error = new Error('save exploded')
    const writeFile = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined)
    const onOperationError = vi.fn()
    const port = fakePort({ writeFile })
    mount({ port, onOperationError })
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('mutated A')

    fireEvent.click(screen.getByRole('button', { name: /^Save/ }))

    await waitFor(() => expect(screen.getByText('save exploded')).toBeTruthy())
    expect((screen.getByLabelText('Source editor') as HTMLTextAreaElement).value).toBe('mutated A')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    expect((screen.getByRole('button', { name: /^Save/ }) as HTMLButtonElement).disabled).toBe(false)
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'save',
      phase: 'operation',
      path: 'a.md',
      message: 'save exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Retry save' }))

    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy())
    expect(writeFile).toHaveBeenNthCalledWith(2, 'a.md', 'mutated A')
    expect(screen.queryByText('save exploded')).toBeNull()
  })

  it('shows the shared save alert for a host-rendered rich editor and allows dismissal', async () => {
    const writeFile = vi.fn().mockRejectedValue(new Error('rich save exploded'))
    const port = fakePort({ writeFile })
    mount({ port, renderArtifact: richArtifact })
    fireEvent.click(await screen.findByTestId('tree-a.md'))
    await waitFor(() => expect(screen.getByTestId('rich-artifact').getAttribute('data-body')).toBe('body A'))
    fireEvent.click(screen.getByTestId('rich-edit'))
    await waitFor(() => expect(screen.getByTestId('rich-artifact').getAttribute('data-dirty')).toBe('true'))
    fireEvent.click(screen.getByTestId('rich-save'))

    await waitFor(() => expect(screen.getByText('rich save exploded')).toBeTruthy())
    expect(screen.getByTestId('rich-artifact').getAttribute('data-dirty')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(screen.queryByText('rich save exploded')).toBeNull()
    expect(screen.getByTestId('rich-artifact').getAttribute('data-dirty')).toBe('true')
  })

  it('a clean file switches immediately with no prompt', async () => {
    mount()
    await openFile('a.md')
    await openFile('b.md')
    expect(screen.queryByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeNull()
    expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('b.md')
  })
})

describe('VaultPaneHandle.openFile completion', () => {
  it('reads an explicit path when the initial tree listing fails', async () => {
    const listTree = vi.fn().mockRejectedValue(new Error('list unavailable'))
    const readFile = vi.fn(async (path: string): Promise<VaultFile> => ({ path, content: 'direct content' }))
    const { paneRef } = mount({ port: fakePort({ listTree, readFile }) })
    await screen.findByText("Couldn't load Vault")

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('unlisted.md') })

    await waitFor(() => expect(readFile).toHaveBeenCalledWith('unlisted.md'))
    expect(await opened).toBe(true)
    expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('unlisted.md')
    expect(screen.getByTestId('artifact').textContent).toBe('direct content')
  })

  it('retries an explicit selected path after the initial tree listing fails', async () => {
    const listTree = vi.fn().mockRejectedValue(new Error('list unavailable'))
    const readFile = vi.fn(async (path: string): Promise<VaultFile> => ({ path, content: 'direct content' }))
    const { paneRef } = mount({
      port: fakePort({ listTree, readFile }),
      selectedPath: 'unlisted.md',
      onSelectedPathChange: vi.fn(),
    })
    await screen.findByText("Couldn't load Vault")

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('unlisted.md') })

    await waitFor(() => expect(readFile).toHaveBeenCalledWith('unlisted.md'))
    expect(await opened).toBe(true)
    expect(screen.getByTestId('artifact').textContent).toBe('direct content')
  })

  it('keeps a first-render request pending until its file is displayed', async () => {
    let finishRead!: (file: VaultFile) => void
    let opened!: Promise<boolean>
    let settled: boolean | null = null
    const paneRef = createRef<VaultPaneHandle>()
    const readFile = vi.fn(() => new Promise<VaultFile>((resolve) => { finishRead = resolve }))

    function OpeningTree(props: VaultTreeRenderProps) {
      useEffect(() => {
        opened = paneRef.current!.openFile('b.md')
        void opened.then((result) => { settled = result })
      }, [])
      return renderTree(props)
    }

    render(createElement(VaultPane, {
      port: fakePort({ readFile }),
      renderTree: (props) => createElement(OpeningTree, props),
      renderArtifact,
      codec: fmCodec,
      ref: paneRef,
    }))
    await screen.findByTestId('tree-b.md')
    await waitFor(() => expect(readFile).toHaveBeenCalledWith('b.md'))
    await act(async () => {})
    expect(settled).toBeNull()

    await act(async () => finishRead({ path: 'b.md', content: 'loaded B' }))
    expect(await opened).toBe(true)
    expect(screen.getByTestId('artifact').textContent).toBe('loaded B')
  })

  it('waits for the requested file to be displayed before resolving true', async () => {
    let finishRead!: (file: VaultFile) => void
    const readFile = vi.fn((path: string) => new Promise<VaultFile>((resolve) => {
      expect(path).toBe('b.md')
      finishRead = resolve
    }))
    const { paneRef } = mount({ port: fakePort({ readFile }) })
    await screen.findByTestId('tree-b.md')

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('b.md') })
    let settled = false
    void opened.then(() => { settled = true })
    await waitFor(() => expect(readFile).toHaveBeenCalledWith('b.md'))
    expect(settled).toBe(false)
    await act(async () => finishRead({ path: 'b.md', content: 'loaded B' }))

    expect(await opened).toBe(true)
    expect(screen.getByTestId('artifact').textContent).toBe('loaded B')
  })

  it('returns false on dirty-navigation cancel and preserves the editor', async () => {
    const { paneRef, port } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('unsaved A')
    const reads = vi.mocked(port.readFile).mock.calls.length

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('b.md') })
    expect(screen.getByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await opened).toBe(false)
    expect(vi.mocked(port.readFile)).toHaveBeenCalledTimes(reads)
    expect((screen.getByLabelText('Source editor') as HTMLTextAreaElement).value).toBe('unsaved A')
  })

  it('returns true after dirty confirmation loads the new file', async () => {
    const { paneRef } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('unsaved A')

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('b.md') })
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))

    expect(await opened).toBe(true)
    expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('b.md')
    expect(screen.getByTestId('artifact').textContent).toContain('body B')
  })

  it('returns false on an invalid directory or failed read', async () => {
    const readFile = vi.fn(async (path: string): Promise<VaultFile> => {
      throw new Error(`missing ${path}`)
    })
    const { paneRef } = mount({ port: fakePort({ readFile }) })
    await screen.findByTestId('tree-folder')

    expect(await paneRef.current!.openFile('folder')).toBe(false)
    expect(readFile).not.toHaveBeenCalled()
    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('missing.md') })
    expect(await opened).toBe(false)
    expect(await screen.findByText('missing missing.md')).toBeTruthy()
  })

  it('settles a superseded request false and ignores its late read', async () => {
    const finishes = new Map<string, (file: VaultFile) => void>()
    const readFile = vi.fn((path: string) => new Promise<VaultFile>((resolve) => { finishes.set(path, resolve) }))
    const { paneRef } = mount({ port: fakePort({ readFile }) })
    await screen.findByTestId('tree-a.md')

    let first!: Promise<boolean>
    act(() => { first = paneRef.current!.openFile('a.md') })
    await waitFor(() => expect(finishes.has('a.md')).toBe(true))
    let second!: Promise<boolean>
    act(() => { second = paneRef.current!.openFile('b.md') })
    expect(await first).toBe(false)
    await waitFor(() => expect(finishes.has('b.md')).toBe(true))
    await act(async () => finishes.get('b.md')!({ path: 'b.md', content: 'current B' }))
    expect(await second).toBe(true)
    await act(async () => finishes.get('a.md')!({ path: 'a.md', content: 'late A' }))
    expect(screen.getByTestId('artifact').textContent).toBe('current B')
  })

  it('does not cancel a valid read when another request names a directory', async () => {
    let finishRead!: (file: VaultFile) => void
    const readFile = vi.fn(() => new Promise<VaultFile>((resolve) => { finishRead = resolve }))
    const { paneRef } = mount({ port: fakePort({ readFile }) })
    await screen.findByTestId('tree-folder')

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('b.md') })
    await waitFor(() => expect(readFile).toHaveBeenCalledWith('b.md'))
    expect(await paneRef.current!.openFile('folder')).toBe(false)
    expect(await Promise.race([opened, Promise.resolve('pending')])).toBe('pending')

    await act(async () => finishRead({ path: 'b.md', content: 'loaded B' }))
    expect(await opened).toBe(true)
    expect(screen.getByTestId('artifact').textContent).toBe('loaded B')
  })

  it('settles pending work false when unmounted or replaced by a tree click', async () => {
    const readFile = vi.fn((path: string) => new Promise<VaultFile>(() => { void path }))
    const first = mount({ port: fakePort({ readFile }) })
    await screen.findByTestId('tree-a.md')
    let opened!: Promise<boolean>
    act(() => { opened = first.paneRef.current!.openFile('a.md') })
    await waitFor(() => expect(readFile).toHaveBeenCalledWith('a.md'))
    first.unmount()
    expect(await opened).toBe(false)

    const second = mount({ port: fakePort({ readFile }) })
    await screen.findByTestId('tree-a.md')
    act(() => { opened = second.paneRef.current!.openFile('a.md') })
    fireEvent.click(screen.getByTestId('tree-b.md'))
    expect(await opened).toBe(false)
  })

  it('settles false when a controlled parent closes the selected file during a read', async () => {
    const paneRef = createRef<VaultPaneHandle>()
    const port = fakePort({ readFile: vi.fn(() => new Promise<VaultFile>(() => {})) })
    let selectPath!: (path: string | null) => void
    function ControlledPane() {
      const [path, setPath] = useState<string | null>(null)
      selectPath = setPath
      return createElement(VaultPane, {
        ref: paneRef,
        port,
        renderTree,
        renderArtifact,
        codec: fmCodec,
        selectedPath: path,
        onSelectedPathChange: setPath,
      })
    }
    render(createElement(ControlledPane))
    await screen.findByTestId('tree-a.md')

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('a.md') })
    await waitFor(() => expect(port.readFile).toHaveBeenCalledWith('a.md'))
    act(() => selectPath(null))
    expect(await opened).toBe(false)
  })

  it('settles false when a controlled parent explicitly rejects the requested path', async () => {
    const onSelectedPathChange = vi.fn(() => false as const)
    const { paneRef } = mount({ selectedPath: null, onSelectedPathChange })
    await screen.findByTestId('tree-a.md')
    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('a.md') })
    expect(onSelectedPathChange).toHaveBeenCalledWith('a.md')
    expect(await Promise.race([opened, Promise.resolve('pending')])).toBe(false)
  })

  it('preserves dirty edits when a controlled parent rejects the confirmed path', async () => {
    const onSelectedPathChange = vi.fn(() => false as const)
    const { paneRef } = mount({ selectedPath: 'a.md', onSelectedPathChange })
    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md'))
    // Match openFile(): let the selected file's draft/mode reset effect finish
    // before switching to Source, so a late reset cannot switch it back to Rich.
    await act(async () => {})
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('unsaved A')

    let opened!: Promise<boolean>
    act(() => { opened = paneRef.current!.openFile('b.md') })
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))

    expect(onSelectedPathChange).toHaveBeenCalledWith('b.md')
    expect(await Promise.race([opened, Promise.resolve('pending')])).toBe(false)
    expect((screen.getByLabelText('Source editor') as HTMLTextAreaElement).value).toBe('unsaved A')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    expect(currentPath()).toBe('a.md')
  })

  it('keeps a dirty confirmation actionable while the user decides', async () => {
    const { paneRef, port } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('unsaved A')
    vi.useFakeTimers()
    try {
      let opened!: Promise<boolean>
      act(() => { opened = paneRef.current!.openFile('b.md') })
      expect(screen.getByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })

      expect(screen.getByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeTruthy()
      expect(await Promise.race([opened, Promise.resolve('pending')])).toBe('pending')
      expect(document.querySelector('[data-vault-path]')?.textContent).toBe('a.md')
      expect((screen.getByLabelText('Source editor') as HTMLTextAreaElement).value).toBe('unsaved A')
      expect(port.readFile).not.toHaveBeenCalledWith('b.md')
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(await opened).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets the data port finish a read after a long wait', async () => {
    let finishRead!: (file: VaultFile) => void
    const readFile = vi.fn((path: string) => path === 'b.md'
      ? new Promise<VaultFile>((resolve) => { finishRead = resolve })
      : Promise.resolve({ path, content: 'body A' }))
    const { paneRef } = mount({ port: fakePort({ readFile }) })
    await openFile('a.md')
    vi.useFakeTimers()
    try {
      let opened!: Promise<boolean>
      act(() => { opened = paneRef.current!.openFile('b.md') })
      expect(readFile).toHaveBeenCalledWith('b.md')
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      expect(await Promise.race([opened, Promise.resolve('pending')])).toBe('pending')

      await act(async () => finishRead({ path: 'b.md', content: 'late B' }))
      expect(await opened).toBe(true)
      expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('b.md')
      expect(screen.getByTestId('artifact').textContent).toBe('late B')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the dirty editor when opening the already displayed file', async () => {
    const { paneRef, port } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('unsaved A')
    const reads = vi.mocked(port.readFile).mock.calls.length

    expect(await paneRef.current!.openFile('a.md')).toBe(true)
    expect(vi.mocked(port.readFile)).toHaveBeenCalledTimes(reads)
    expect((screen.getByLabelText('Source editor') as HTMLTextAreaElement).value).toBe('unsaved A')
  })
})

describe('VaultPane — rich/source switch recomputes dirty via the codec', () => {
  it('toggling modes on a pristine file does NOT mark it dirty (lossless round trip)', async () => {
    mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    expect(screen.getByText('Saved')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Edit as rich text'))
    fireEvent.click(screen.getByLabelText('Edit as source'))
    expect(screen.getByText('Saved')).toBeTruthy()
  })

  it('source edits that change saved content mark dirty; reverting them clears it', async () => {
    mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('different')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    await typeSource('---\ntitle: A\n---\nbody A')
    expect(screen.getByText('Saved')).toBeTruthy()
  })

  it('carries a dirty source edit into rich mode and back without losing the dirty flag', async () => {
    mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    await typeSource('---\ntitle: A\n---\nedited body')
    fireEvent.click(screen.getByLabelText('Edit as rich text'))
    fireEvent.click(screen.getByLabelText('Edit as source'))
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
  })
})

describe('VaultPane — create / delete call the port', () => {
  it('create calls port.createFile, refreshes, and selects the new file', async () => {
    const { port } = mount()
    await waitFor(() => expect(port.listTree).toHaveBeenCalled())
    fireEvent.click(screen.getByLabelText('New file'))
    fireEvent.change(screen.getByLabelText('New file path'), { target: { value: 'new.md' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    })
    expect(port.createFile).toHaveBeenCalledWith('new.md')
    expect((port.listTree as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1)
  })

  it('delete calls port.deleteFile after confirmation and clears the selection', async () => {
    const { port } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Delete this file'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete file' }))
    })
    expect(port.deleteFile).toHaveBeenCalledWith('a.md')
    await waitFor(() => expect(screen.queryByTestId('artifact')).toBeNull())
  })

  it('keeps the create dialog input after rejection and retries the mutation', async () => {
    const error = new Error('create exploded')
    const createdTree = [...TREE, { name: 'new.md', path: 'new.md', type: 'file' as const }]
    const listTree = vi.fn()
      .mockResolvedValueOnce(TREE)
      .mockResolvedValueOnce(createdTree)
    const createFile = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce('new.md')
    const onOperationError = vi.fn()
    const port = fakePort({ listTree, createFile })
    mount({ port, onOperationError })
    await screen.findByTestId('tree-a.md')
    fireEvent.click(screen.getByLabelText('New file'))
    fireEvent.change(screen.getByLabelText('New file path'), { target: { value: 'new.md' } })

    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(screen.getByText('create exploded')).toBeTruthy())
    expect(screen.getByRole('alertdialog', { name: 'Create file' })).toBeTruthy()
    expect((screen.getByLabelText('New file path') as HTMLInputElement).value).toBe('new.md')
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(false)
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'create',
      phase: 'operation',
      path: 'new.md',
      message: 'create exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Create file' })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('new.md'))
    expect(createFile).toHaveBeenCalledTimes(2)
  })

  it('keeps the delete dialog and selection after rejection and retries the mutation', async () => {
    const error = new Error('delete exploded')
    const listTree = vi.fn()
      .mockResolvedValueOnce(TREE)
      .mockResolvedValueOnce(TREE.filter((node) => node.path !== 'a.md'))
    const deleteFile = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined)
    const onOperationError = vi.fn()
    const port = fakePort({ listTree, deleteFile })
    mount({ port, onOperationError })
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Delete this file'))

    fireEvent.click(screen.getByRole('button', { name: 'Delete file' }))

    await waitFor(() => expect(screen.getByText('delete exploded')).toBeTruthy())
    expect(screen.getByRole('alertdialog', { name: 'Delete file?' })).toBeTruthy()
    expect(currentPath()).toBe('a.md')
    expect((screen.getByRole('button', { name: 'Delete file' }) as HTMLButtonElement).disabled).toBe(false)
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'delete',
      phase: 'operation',
      path: 'a.md',
      message: 'delete exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Delete file' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Delete file?' })).toBeNull())
    await waitFor(() => expect(screen.queryByTestId('artifact')).toBeNull())
    expect(deleteFile).toHaveBeenCalledTimes(2)
  })

  it('reports create success followed by refresh failure and retries only the listing', async () => {
    const error = new Error('post-create refresh exploded')
    const createdTree = [...TREE, { name: 'new.md', path: 'new.md', type: 'file' as const }]
    const listTree = vi.fn()
      .mockResolvedValueOnce(TREE)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(createdTree)
    const createFile = vi.fn().mockResolvedValue('new.md')
    const onOperationError = vi.fn()
    const port = fakePort({ listTree, createFile })
    mount({ port, onOperationError })
    await screen.findByTestId('tree-a.md')
    fireEvent.click(screen.getByLabelText('New file'))
    fireEvent.change(screen.getByLabelText('New file path'), { target: { value: 'new.md' } })

    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(screen.getByText(/The file was created, but Vault couldn't refresh/)).toBeTruthy())
    expect(screen.queryByRole('alertdialog', { name: 'Create file' })).toBeNull()
    expect(createFile).toHaveBeenCalledTimes(1)
    expect(onOperationError).toHaveBeenCalledTimes(1)
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'create',
      phase: 'post-mutation-refresh',
      path: 'new.md',
      message: 'post-create refresh exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Retry vault refresh' }))

    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('new.md'))
    expect(createFile).toHaveBeenCalledTimes(1)
    expect(listTree).toHaveBeenCalledTimes(3)
  })

  it('reports delete success followed by refresh failure and retries only the listing', async () => {
    const error = new Error('post-delete refresh exploded')
    const remainingTree = TREE.filter((node) => node.path !== 'a.md')
    const listTree = vi.fn()
      .mockResolvedValueOnce(TREE)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(remainingTree)
    const deleteFile = vi.fn().mockResolvedValue(undefined)
    const onOperationError = vi.fn()
    const port = fakePort({ listTree, deleteFile })
    mount({ port, onOperationError })
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Delete this file'))

    fireEvent.click(screen.getByRole('button', { name: 'Delete file' }))

    await waitFor(() => expect(screen.getByText(/The file was deleted, but Vault couldn't refresh/)).toBeTruthy())
    expect(screen.queryByTestId('artifact')).toBeNull()
    expect(deleteFile).toHaveBeenCalledTimes(1)
    expect(onOperationError).toHaveBeenCalledTimes(1)
    expect(onOperationError).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'delete',
      phase: 'post-mutation-refresh',
      path: 'a.md',
      message: 'post-delete refresh exploded',
      cause: error,
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Retry vault refresh' }))

    await waitFor(() => expect(screen.queryByText('post-delete refresh exploded')).toBeNull())
    expect(screen.queryByTestId('tree-a.md')).toBeNull()
    expect(deleteFile).toHaveBeenCalledTimes(1)
    expect(listTree).toHaveBeenCalledTimes(3)
  })
})

describe('VaultPane — read-only (canWrite=false)', () => {
  it('hides create, delete, and the source/rich editor toggles', async () => {
    mount({ canWrite: false })
    await openFile('a.md')
    expect(screen.queryByLabelText('New file')).toBeNull()
    expect(screen.queryByLabelText('Delete this file')).toBeNull()
    expect(screen.queryByLabelText('Edit as source')).toBeNull()
    expect(screen.queryByLabelText('Edit as rich text')).toBeNull()
    // the artifact still renders
    expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md')
  })
})

describe('VaultPane — controlled selection', () => {
  it('drives selection from props and reports changes via onSelectedPathChange', async () => {
    const onSelectedPathChange = vi.fn()
    const port = fakePort()
    const { rerender } = render(
      createElement(VaultPane, {
        port,
        renderTree,
        renderArtifact,
        codec: fmCodec,
        selectedPath: 'a.md',
        onSelectedPathChange,
      }),
    )
    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md'))

    // a clean switch is reported, not applied locally (controlled)
    fireEvent.click(screen.getByTestId('tree-b.md'))
    expect(onSelectedPathChange).toHaveBeenCalledWith('b.md')
    // still showing a.md until the parent updates the prop
    expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md')

    rerender(
      createElement(VaultPane, {
        port,
        renderTree,
        renderArtifact,
        codec: fmCodec,
        selectedPath: 'b.md',
        onSelectedPathChange,
      }),
    )
    await waitFor(() => expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('b.md'))
  })
})

describe('VaultPane — dock seam', () => {
  it('renders the dock only when renderDock is supplied and a file is open', async () => {
    const renderDock = vi.fn(() => createElement('div', { 'data-testid': 'dock' }, 'dock'))
    mount({ renderDock })
    expect(screen.queryByTestId('dock')).toBeNull()
    await openFile('a.md')
    expect(screen.getByTestId('dock')).toBeTruthy()
  })
})

describe('VaultPane — dock toggle + refreshKey + headerActions', () => {
  const openDock = (props: VaultDockRenderProps) =>
    createElement('div', { 'data-testid': 'dock', 'data-open': String(props.open) }, props.file?.path ?? '')

  it('dockToggle=false renders a persistent dock — no toggle, always open with the file', async () => {
    mount({ renderDock: openDock, dockToggle: false })
    await openFile('a.md')
    expect(screen.getByTestId('dock').getAttribute('data-open')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Discuss' })).toBeNull()
  })

  it('a custom dockToggle sets the label and can stay enabled while dirty', async () => {
    mount({ renderDock: openDock, dockToggle: { label: 'Review', disabledWhenDirty: false }, renderArtifact: richArtifact })
    fireEvent.click(await screen.findByTestId('tree-a.md'))
    await waitFor(() => expect(screen.getByTestId('rich-artifact').getAttribute('data-body')).toBe('body A'))
    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy()
    fireEvent.click(screen.getByTestId('rich-edit'))
    await waitFor(() => expect(screen.getByTestId('rich-artifact').getAttribute('data-dirty')).toBe('true'))
    expect((screen.getByRole('button', { name: 'Review' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('bumping refreshKey re-lists the tree and re-reads the open file', async () => {
    const port = fakePort()
    const el = (key: number) => createElement(VaultPane, { port, renderTree, renderArtifact, codec: fmCodec, refreshKey: key })
    const { rerender } = render(el(1))
    await openFile('a.md')
    const lists = (port.listTree as ReturnType<typeof vi.fn>).mock.calls.length
    const reads = (port.readFile as ReturnType<typeof vi.fn>).mock.calls.length
    rerender(el(2))
    await waitFor(() => expect((port.listTree as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(lists))
    await waitFor(() => expect((port.readFile as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(reads))
  })

  it('headerActions renders in the tree-pane header', async () => {
    mount({ headerActions: createElement('button', { 'data-testid': 'upload-btn' }, 'Upload') })
    expect(await screen.findByTestId('upload-btn')).toBeTruthy()
  })
})

/**
 * A folder row used to be a dead target: `collectFilePaths` kept only files, so
 * a directory path resolved to nothing. Clicking a folder makes it the vault's
 * active folder — a new file lands in it, and clicking it again clears it. The
 * search keeps covering the whole vault: expanding a folder used to narrow it
 * silently, and a founder's search for a word in another folder found nothing.
 */
describe('VaultPane — folder clicks', () => {
  it('makes a clicked folder the new-file target while search still covers the whole vault', async () => {
    mount()
    fireEvent.click(await screen.findByTestId('tree-folder'))

    // Visible feedback: the folder is named in the pane as where new files go.
    expect(screen.getByText('folder', { selector: '[data-vault-folder]' })).toBeTruthy()
    expect(screen.getByText('New files go in')).toBeTruthy()

    // "m" matches a.md, b.md AND folder/c.md; all three stay findable.
    fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'm' } })
    expect(screen.getByTestId('tree-folder/c.md')).toBeTruthy()
    expect(screen.getByTestId('tree-a.md')).toBeTruthy()
    expect(screen.getByTestId('tree-b.md')).toBeTruthy()
  })

  it('clicking the same folder again clears it and restores the whole-vault search', async () => {
    mount()
    const folder = await screen.findByTestId('tree-folder')
    fireEvent.click(folder)
    // Asserted before the second click so "never activated" cannot pass as
    // "activated then cleared".
    expect(screen.getByText('folder', { selector: '[data-vault-folder]' })).toBeTruthy()
    fireEvent.click(folder)

    expect(screen.queryByText('folder', { selector: '[data-vault-folder]' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'm' } })
    expect(screen.getByTestId('tree-a.md')).toBeTruthy()
    expect(screen.getByTestId('tree-folder/c.md')).toBeTruthy()
  })

  it('creates the next file inside the active folder, and refuses the bare folder path', async () => {
    const { port } = mount()
    fireEvent.click(await screen.findByTestId('tree-folder'))

    fireEvent.click(screen.getByLabelText('New file in folder'))
    const pathInput = screen.getByLabelText('New file path') as HTMLInputElement
    expect(pathInput.value).toBe('folder/')
    // A folder prefix is not yet a file — Create stays refused until it names one.
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(pathInput, { target: { value: 'folder/new.md' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(port.createFile).toHaveBeenCalledWith('folder/new.md'))
  })

  it('drops the active folder when a refresh removes it', async () => {
    const listTree = vi.fn()
      .mockResolvedValueOnce(TREE)
      .mockResolvedValueOnce(TREE.filter((n) => n.type === 'file'))
    const port = fakePort({ listTree })
    mount({ port })

    fireEvent.click(await screen.findByTestId('tree-folder'))
    expect(screen.getByText('folder', { selector: '[data-vault-folder]' })).toBeTruthy()

    fireEvent.click(screen.getByLabelText('Refresh vault'))
    await waitFor(() =>
      expect(screen.queryByText('folder', { selector: '[data-vault-folder]' })).toBeNull(),
    )
  })
})

describe('VaultPane — background refresh continuity', () => {
  it('keeps the tree and document mounted and reads once after the refreshed listing', async () => {
    let finishTree!: (tree: VaultTreeNode[]) => void
    let finishRead!: (file: VaultFile) => void
    const port = fakePort()
    const view = (key: number) => createElement(VaultPane, { port, renderTree, renderArtifact, codec: fmCodec, canWrite: true, refreshKey: key })
    const { rerender } = render(view(0))
    await openFile('a.md')
    const artifact = screen.getByTestId('artifact')
    const tree = screen.getByTestId('tree')
    const reads = vi.mocked(port.readFile).mock.calls.length
    vi.mocked(port.listTree).mockImplementationOnce(() => new Promise((resolve) => { finishTree = resolve }))
    vi.mocked(port.readFile).mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve }))
    rerender(view(1))
    await waitFor(() => expect(finishTree).toBeDefined())
    expect(screen.getByTestId('tree')).toBe(tree)
    expect(screen.getByTestId('artifact')).toBe(artifact)
    expect(port.readFile).toHaveBeenCalledTimes(reads)
    await act(async () => finishTree(TREE))
    await waitFor(() => expect(finishRead).toBeDefined())
    expect(screen.getByTestId('artifact')).toBe(artifact)
    await act(async () => finishRead({ path: 'a.md', content: '---\ntitle: A\n---\nbody A' }))
    expect(screen.getByTestId('artifact')).toBe(artifact)
    expect(port.readFile).toHaveBeenCalledTimes(reads + 1)
  })

  it('preserves fresh source edits when an in-flight refresh finishes', async () => {
    let finishRead!: (file: VaultFile) => void
    const port = fakePort()
    const view = (key: number) => createElement(VaultPane, { port, renderTree, renderArtifact, codec: fmCodec, canWrite: true, refreshKey: key })
    const { rerender } = render(view(0))
    await openFile('a.md')
    fireEvent.click(screen.getByLabelText('Edit as source'))
    vi.mocked(port.readFile).mockImplementation(() => new Promise((resolve) => { finishRead = resolve }))
    rerender(view(1))
    await waitFor(() => expect(finishRead).toBeDefined())
    const editor = screen.getByRole('textbox', { name: 'Source editor' })
    fireEvent.change(editor, { target: { value: 'my unsaved work' } })
    await act(async () => finishRead({ path: 'a.md', content: 'new agent version' }))
    expect(screen.getByRole('textbox', { name: 'Source editor' })).toBe(editor)
    expect((editor as HTMLTextAreaElement).value).toBe('my unsaved work')
  })
})

describe('VaultPane — refresh races', () => {
  it('ignores an older listing that finishes after the latest refresh', async () => {
    let finishOld!: (tree: VaultTreeNode[]) => void
    const port = fakePort()
    const view = (key: number) => createElement(VaultPane, { port, renderTree, renderArtifact, refreshKey: key })
    const { rerender } = render(view(0))
    await openFile('a.md')
    vi.mocked(port.listTree).mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve }))
    rerender(view(1))
    await waitFor(() => expect(finishOld).toBeDefined())
    rerender(view(2))
    await waitFor(() => expect(port.listTree).toHaveBeenCalledTimes(3))
    await act(async () => finishOld([]))
    expect(screen.getByTestId('tree-a.md')).toBeTruthy()
    expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md')
  })

  it('keeps loading explicit for a new selection and ignores the prior file response', async () => {
    let finishA!: (file: VaultFile) => void
    let finishB!: (file: VaultFile) => void
    const port = fakePort()
    const view = (key: number) => createElement(VaultPane, { port, renderTree, renderArtifact, refreshKey: key })
    const { rerender } = render(view(0))
    await openFile('a.md')
    vi.mocked(port.readFile).mockImplementation((path) => new Promise((resolve) => {
      if (path === 'a.md') finishA = resolve
      else finishB = resolve
    }))
    rerender(view(1))
    await waitFor(() => expect(finishA).toBeDefined())
    fireEvent.click(screen.getByTestId('tree-b.md'))
    await waitFor(() => expect(finishB).toBeDefined())
    expect(screen.queryByTestId('artifact')).toBeNull()
    await act(async () => finishB({ path: 'b.md', content: 'B current' }))
    await act(async () => finishA({ path: 'a.md', content: 'A late' }))
    expect(screen.getByTestId('artifact').textContent).toBe('B current')
  })

  it('discloses a failed background read while preserving the loaded document', async () => {
    const port = fakePort()
    const view = (key: number) => createElement(VaultPane, { port, renderTree, renderArtifact, refreshKey: key })
    const { rerender } = render(view(0))
    await openFile('a.md')
    vi.mocked(port.readFile).mockRejectedValueOnce(new Error('refresh read failed'))
    rerender(view(1))
    await waitFor(() => expect(screen.getByText('refresh read failed')).toBeTruthy())
    expect(screen.getByTestId('artifact').getAttribute('data-path')).toBe('a.md')
    fireEvent.click(screen.getByRole('button', { name: 'Retry file refresh' }))
    await waitFor(() => expect(screen.queryByText('refresh read failed')).toBeNull())
  })
})

it('coalesces a refresh with a pending save into one read after both settle', async () => {
  let finishTree!: (tree: VaultTreeNode[]) => void
  let finishSave!: () => void
  let saved = '---\ntitle: A\n---\nbody A'
  const port = fakePort({
    readFile: vi.fn(async (path) => ({ path, content: saved })),
    writeFile: vi.fn((_path, content) => new Promise<void>((resolve) => {
      finishSave = () => { saved = content; resolve() }
    })),
  })
  const view = (key: number) => createElement(VaultPane, { port, renderTree, renderArtifact, codec: fmCodec, refreshKey: key })
  const { rerender } = render(view(0))
  await openFile('a.md')
  const reads = vi.mocked(port.readFile).mock.calls.length
  fireEvent.click(screen.getByLabelText('Edit as source'))
  await typeSource('saved new draft')
  fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
  vi.mocked(port.listTree).mockImplementationOnce(() => new Promise((resolve) => { finishTree = resolve }))
  rerender(view(1))
  await waitFor(() => expect(finishTree).toBeDefined())
  await act(async () => finishTree(TREE))
  expect(port.readFile).toHaveBeenCalledTimes(reads)
  await act(async () => finishSave())
  await waitFor(() => expect(port.readFile).toHaveBeenCalledTimes(reads + 1))
  expect((screen.getByRole('textbox', { name: 'Source editor' }) as HTMLTextAreaElement).value).toBe('saved new draft')
})

describe('VaultPane — empty vault, empty search, pane switcher', () => {
  it('replaces a blank tree with an empty state that offers New file, in the same geometry as a filled vault', async () => {
    const tree = vi.fn(renderTree)
    mount({ port: fakePort({ listTree: vi.fn(async () => []) }), renderTree: tree })
    const loadingTree = document.querySelector('[data-vault-tree]')!.className
    expect(await screen.findByText('No files yet')).toBeTruthy()
    expect(tree).not.toHaveBeenCalled()
    // The listing answering "empty" must not move the pane: same tree column, search kept but disabled.
    expect(document.querySelector('[data-vault-tree]')!.className).toBe(loadingTree)
    expect((screen.getByLabelText('Search vault') as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.getByRole('region', { hidden: true, name: 'Vault document' }).className).toContain('@[60rem]/vault:flex')
    fireEvent.click(screen.getAllByRole('button', { name: 'New file' })[0]!)
    expect(screen.getByLabelText('New file path')).toBeTruthy()
  })

  it('explains a read-only empty vault without offering an action it cannot take', async () => {
    mount({ port: fakePort({ listTree: vi.fn(async () => []) }), canWrite: false })
    expect(await screen.findByText('Files appear here once they are added.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New file' })).toBeNull()
  })

  it('renders a product empty state in place of the default', async () => {
    mount({
      port: fakePort({ listTree: vi.fn(async () => []) }),
      treeEmptyState: createElement('p', null, 'Upload a contract to start'),
    })
    expect(await screen.findByText('Upload a contract to start')).toBeTruthy()
    expect(screen.queryByText('No files yet')).toBeNull()
  })

  it('says when a search matches nothing and clears it', async () => {
    mount()
    await screen.findByTestId('tree-a.md')
    fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'zzz' } })
    expect(screen.getByText('No files match “zzz”.')).toBeTruthy()
    expect(screen.queryByTestId('tree')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(await screen.findByTestId('tree-a.md')).toBeTruthy()
  })

  it('shows the narrow-pane switcher only once a document is open', async () => {
    mount()
    await screen.findByTestId('tree-a.md')
    expect(screen.queryByRole('navigation', { name: 'Vault navigation' })).toBeNull()
    await openFile('a.md')
    const nav = screen.getByRole('navigation', { name: 'Vault navigation' })
    expect(nav.textContent).toContain('Files')
    expect(nav.textContent).toContain('a.md')
  })
})

describe('VaultPane — dock placement by pane width', () => {
  const dock = (props: VaultDockRenderProps) =>
    createElement('div', { 'data-testid': 'dock', 'data-open': String(props.open), 'data-placement': props.placement }, 'review')

  function withPaneWidth(width: number) {
    const original = globalThis.ResizeObserver
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    return () => { globalThis.ResizeObserver = original; rect.mockRestore() }
  }

  it('opens a persistent dock in the document pane on a narrow pane instead of squeezing the document', async () => {
    const restore = withPaneWidth(390)
    try {
      mount({ renderDock: dock, dockToggle: false, dockLabel: 'Review' })
      await openFile('a.md')
      // The document is what a narrow pane shows first; the dock is one tap away.
      expect(screen.queryByTestId('dock')).toBeNull()
      expect(screen.getByTestId('artifact')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Review' }))
      expect(screen.getByTestId('dock').closest('[data-vault-dock="inline"]')).toBeTruthy()
      expect(screen.getByTestId('dock').getAttribute('data-placement')).toBe('inline')
      expect(screen.queryByTestId('artifact')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Review' }))
      expect(screen.getByTestId('artifact')).toBeTruthy()
    } finally {
      restore()
    }
  })

  it('keeps a persistent dock beside the document on a wide pane, with no toggle', async () => {
    const restore = withPaneWidth(1200)
    try {
      mount({ renderDock: dock, dockToggle: false, dockLabel: 'Review' })
      await openFile('a.md')
      expect(screen.getByTestId('dock').closest('[data-vault-dock="inline"]')).toBeNull()
      expect(screen.getByTestId('dock').getAttribute('data-placement')).toBe('side')
      expect(screen.getByTestId('artifact')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Review' })).toBeNull()
    } finally {
      restore()
    }
  })
})

/**
 * Saved work has to be findable by what it says, not only by its file name:
 * a founder searched for a word inside a file the agent wrote and was told no
 * file matched.
 */
describe('VaultPane — content search', () => {
  function searchPort(searchContent: VaultDataPort['searchContent']) {
    return fakePort({ searchContent })
  }

  it('lists files whose text contains the query, with the match marked, and opens one', async () => {
    const searchContent = vi.fn(async () => [
      { path: 'folder/c.md', snippet: 'pricing for beehiiv starts free' },
    ])
    const { port } = mount({ port: searchPort(searchContent) })
    await screen.findByTestId('tree-a.md')

    fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'beehiiv' } })
    // No file NAME matches, so the pane waits for contents instead of saying "no files".
    expect(screen.queryByText('No files match “beehiiv”.')).toBeNull()
    const results = await screen.findByRole('region', { name: 'In file contents' })
    await waitFor(() => expect(results.textContent).toContain('pricing for beehiiv starts free'))
    expect(results.querySelector('mark')?.textContent).toBe('beehiiv')
    expect(searchContent).toHaveBeenCalledWith('beehiiv', expect.objectContaining({ signal: expect.any(AbortSignal) }))

    fireEvent.click(screen.getByRole('button', { name: /c\.md/ }))
    await waitFor(() => expect(port.readFile).toHaveBeenCalledWith('folder/c.md'))
  })

  it('sends one search after the reader stops typing', async () => {
    const searchContent = vi.fn(async () => [])
    mount({ port: searchPort(searchContent) })
    await screen.findByTestId('tree-a.md')
    const box = screen.getByLabelText('Search vault')
    fireEvent.change(box, { target: { value: 'bo' } })
    fireEvent.change(box, { target: { value: 'bod' } })
    fireEvent.change(box, { target: { value: 'body' } })
    await waitFor(() => expect(searchContent).toHaveBeenCalledTimes(1))
    expect(searchContent).toHaveBeenCalledWith('body', expect.anything())
  })

  it('says plainly when neither names nor contents match', async () => {
    mount({ port: searchPort(vi.fn(async () => [])) })
    await screen.findByTestId('tree-a.md')
    fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'zzz' } })
    expect(await screen.findByText('No files match “zzz”.')).toBeTruthy()
  })

  it('keeps name matches on screen and reports a failed content search with a retry', async () => {
    const searchContent = vi.fn()
      .mockRejectedValueOnce(new Error('Search is unavailable right now.'))
      .mockResolvedValueOnce([{ path: 'b.md', snippet: 'body B' }])
    mount({ port: searchPort(searchContent) })
    await screen.findByTestId('tree-a.md')
    fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'a.md' } })
    expect(screen.getByTestId('tree-a.md')).toBeTruthy()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't search file contents. Search is unavailable right now.")
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'In file contents' }).textContent).toContain('body B'))
  })

  it('names the search scope in the placeholder only when contents are searched', async () => {
    mount({ port: searchPort(vi.fn(async () => [])) })
    await screen.findByTestId('tree-a.md')
    expect((screen.getByLabelText('Search vault') as HTMLInputElement).placeholder).toBe('Search vault names and text…')
    cleanup()
    mount()
    await screen.findByTestId('tree-a.md')
    expect((screen.getByLabelText('Search vault') as HTMLInputElement).placeholder).toBe('Search vault…')
  })
})

/** The agent rewrites files in place; a founder needs to see and recover what was there before. */
describe('VaultPane — history', () => {
  function historyPort() {
    const versions: Record<string, string> = { r2: '---\ntitle: A\n---\nbody A', r1: '---\ntitle: A\n---\nfirst draft of A' }
    return fakePort({
      listRevisions: vi.fn(async () => [
        { id: 'r2', savedAt: '2026-10-11T12:56:00.000Z', author: 'Agent', current: true },
        { id: 'r1', savedAt: '2026-10-11T09:10:00.000Z', author: 'You' },
      ]),
      readRevision: vi.fn(async (_path: string, id: string) => versions[id] ?? ''),
    })
  }

  it('lists saved versions, previews an older one read-only, and restores it as the newest', async () => {
    const port = historyPort()
    const seen: VaultArtifactRenderProps[] = []
    mount({
      port,
      renderArtifact: (props: VaultArtifactRenderProps) => {
        seen.push(props)
        return renderArtifact(props)
      },
    })
    await openFile('a.md')
    fireEvent.click(screen.getByRole('button', { name: 'History' }))

    const versions = await screen.findByRole('navigation', { name: 'Saved versions' })
    await waitFor(() => expect(versions.textContent).toContain('Current'))
    expect(versions.textContent).toContain('Agent')
    expect(versions.textContent).toContain('You')

    fireEvent.click(screen.getByRole('button', { name: /You/ }))
    await waitFor(() => expect(screen.getByTestId('artifact').textContent).toContain('first draft of A'))
    expect(seen.at(-1)?.canWrite).toBe(false)
    expect(seen.at(-1)?.revision?.id).toBe('r1')

    fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore version' }))
    await waitFor(() => expect(port.writeFile).toHaveBeenCalledWith('a.md', '---\ntitle: A\n---\nfirst draft of A'))
    // Back on the document, re-read from the port.
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Saved versions' })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('artifact').textContent).toContain('first draft of A'))
  })

  it('offers no Restore for the current version or a read-only reader', async () => {
    mount({ port: historyPort(), canWrite: false })
    await openFile('a.md')
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    await screen.findByRole('navigation', { name: 'Saved versions' })
    fireEvent.click(await screen.findByRole('button', { name: /You/ }))
    await waitFor(() => expect(screen.getByTestId('artifact').textContent).toContain('first draft of A'))
    expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull()
  })

  it('holds History while the open file has unsaved edits', async () => {
    mount({ port: historyPort() })
    await openFile('a.md')
    fireEvent.click(screen.getByRole('button', { name: 'Edit as source' }))
    fireEvent.change(screen.getByLabelText('Source editor'), { target: { value: 'edited' } })
    expect((screen.getByRole('button', { name: 'History' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows no History control when the port keeps no versions', async () => {
    mount()
    await openFile('a.md')
    expect(screen.queryByRole('button', { name: 'History' })).toBeNull()
  })
})

describe('VaultPane — save state for a host editor', () => {
  it('tells the artifact renderer while a save is in flight', async () => {
    let finish: () => void = () => {}
    const writeFile = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const seen: boolean[] = []
    mount({
      port: fakePort({ writeFile }),
      renderArtifact: (props: VaultArtifactRenderProps) => {
        seen.push(props.saving)
        return createElement(
          'div',
          { 'data-testid': 'artifact', 'data-path': props.file?.path ?? '' },
          createElement('button', { type: 'button', onClick: () => props.onRichChange({ fm: 'title: A', body: 'changed' }) }, 'edit'),
          createElement('button', { type: 'button', onClick: () => props.onSave() }, 'host save'),
        )
      },
    })
    await openFile('a.md')
    fireEvent.click(screen.getByRole('button', { name: 'edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'host save' }))
    await waitFor(() => expect(seen.at(-1)).toBe(true))
    await act(async () => { finish() })
    await waitFor(() => expect(seen.at(-1)).toBe(false))
  })

  it('saves the source editor on Ctrl+S and shows one save state', async () => {
    const { port } = mount()
    await openFile('a.md')
    fireEvent.click(screen.getByRole('button', { name: 'Edit as source' }))
    const editor = screen.getByLabelText('Source editor')
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull()
    fireEvent.change(editor, { target: { value: 'edited' } })
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
    await waitFor(() => expect(port.writeFile).toHaveBeenCalledWith('a.md', 'edited'))
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy())
  })
})
