/**
 * ChatComposer — the shared message input every agent app used to hand-roll:
 * an auto-resizing textarea (Enter sends, Shift+Enter inserts a newline), an
 * opt-in attach + drag-and-drop + clipboard-paste surface with pending-file
 * chips, an opt-in `@`-mention mode (`mention`) that swaps the textarea for a
 * lazily loaded rich input with atomic mention pills, a streaming Stop/Send
 * toggle, a slot for inline controls (model picker, reasoning effort), and a
 * Cmd/Ctrl+L focus shortcut.
 *
 * Files arrive by three routes — the picker dialog, a drop, and a paste — and
 * all three funnel through `accept` (`./composer-file-accept`) before they
 * reach `onAttach`, so a type the picker will not offer cannot get in by
 * another route. What `accept` refuses goes to `onRejectFiles` with a reason;
 * without that prop a refusal is silent, which is what the native picker also
 * does. Size and count limits stay the host's job — `useComposerAttachments`
 * owns them, because they depend on what is already staged.
 *
 * A REJECTED send never destroys the draft. By default the input clears optimistically —
 * the composer stays editable while a turn streams precisely so the next
 * message can be typed against a live answer, and holding the sent text in the
 * box until the server confirms would put the clear on a collision course with
 * that typing. So the clear happens immediately and the draft is held until the
 * send is known to have landed: a handler that throws, rejects, or returns
 * `{ ok: false }` puts the exact bytes back with the caret where it was, names
 * the reason, and reports `onSendFailed` so the host can restore the
 * attachments it consumed. If the user has already typed a replacement, the
 * unsent text is shown in the notice with its own Retry instead of overwriting
 * what they typed — neither draft is ever destroyed. Controlled hosts may set
 * `clearOnSend={false}` and clear at their acceptance boundary, guarding later edits.
 *
 * Styling contract matches the rest of `web-react`: Tailwind over the shared
 * design tokens (`bg-card`, `border-border`, `text-foreground`, `bg-primary`, …)
 * and inline-SVG glyphs. It defines NO `--chat-*` / `--brand-*` custom
 * properties, so it themes correctly in any shell that provides the standard
 * tokens — the input renders on-palette instead of collapsing to unstyled
 * fallbacks when a host hasn't defined a private chat-token set.
 */

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent, type ReactNode,
} from 'react'

import { ChatComposer as ComposerFrame, ComposerAttachMenu } from '@tangle-network/ui/chat'

import { OVERLAY_SHADOW, POPOVER_OPTION_FOCUS, PopoverSurface } from './controls'
import { formatDictationElapsed, useDictation, type DictationAudio } from './use-dictation'
import { LazyLoadBoundary } from './lazy-load-boundary'
import { useWorkspacePrewarmHandle } from './workspace-prewarm'
import { useComposerCommands } from './use-composer-commands'
import { useComposerFileIntake } from './use-composer-file-intake'
import { useComposerSend } from './use-composer-send'
import { StopGlyph, PaperclipGlyph, FolderGlyph, CloseGlyph, RetryGlyph, UploadGlyph, MicGlyph } from './composer-glyphs'
import { appendDictatedText, type ChatComposerProps } from './chat-composer-types'


/**
 * The TipTap editor is a lazy chunk: only consumers that pass `mention` pull
 * the editor stack into their bundle, and only when the mention path renders.
 * The `@tiptap/*` packages behind it are OPTIONAL peers reached only
 * through `loadMentionEditor`'s dynamic imports — a bundler replaces a missing
 * one with a runtime-throwing stub, so a consumer without them still builds.
 */
function createLazyMentionEditor() {
  return lazy(() => import('./mention-editor').then((m) => m.loadMentionEditor()))
}

export * from './chat-composer-types'

const DEFAULT_MAX_HEIGHT = 168

/** The input's own 28px line box and its `py-1` padding, in pixels. The
 *  `minRows` floor is computed from them so the CSS floor and the `rows`
 *  attribute cannot drift apart at a row count other than the default. */
const LINE_HEIGHT = 28
const TEXTAREA_PADDING_Y = 8

const DEFAULT_SEND_FAILURE = "Message not sent. Your draft is still here — try again."
function useChatComposerViewState({
  onSend,
  onSendParts,
  onSendFailed,
  clearOnSend,
  sendFailureMessage = DEFAULT_SEND_FAILURE,
  onCancel,
  isStreaming = false,
  disabled = false,
  sendDisabled = false,
  twoRows = false,
  oneRowWhileEmpty = false,
  placeholder = 'Message the agent…',
  value,
  onValueChange,
  initialValue,
  seed,
  onSeedApplied,
  controls,
  onAttach,
  renderAttachButton,
  onAttachFolder,
  pendingFiles = [],
  renderPendingFiles,
  onRemoveFile,
  onRetryFile,
  accept,
  onRejectFiles,
  dropTitle = 'Drop files to add context',
  dropDescription = 'They attach to your next message.',
  contextItems = [],
  canSubmitAttachmentsOnly = false,
  attachmentsNotReadyMessage,
  canSubmitWhileBusy = false,
  sendWhileStreaming = false,
  runningStatus = 'Responding',
  onStopAndSend,
  autoFocus,
  minRows = 1,
  maxHeight = DEFAULT_MAX_HEIGHT,
  trailing,
  mention,
  slashCommands,
  eligibleSkills = [],
  selectedSkillId,
  onSelectedSkillChange,
  onDictate,
  onDictateError,
  voice,

  focusShortcut = true,
  onFocusWithin,
  floating = false,
  sendLabel = 'Send',
  sendVariant = 'icon',
  sendTone,
  className,
}: ChatComposerProps) {
  const shellPrewarm = useWorkspacePrewarmHandle()
  const focusWithin = onFocusWithin ?? shellPrewarm?.reassert
  const isControlled = value !== undefined
  const [internal, setInternal] = useState(initialValue ?? '')
  const text = isControlled ? value : internal
  const MentionEditor = useMemo(createLazyMentionEditor, [])
  // A send outcome arrives after the render that dispatched it, so the restore
  // decision must read the LIVE draft, not the one captured in that closure.
  const textRef = useRef(text)
  textRef.current = text

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // Set by the mention editor so autofocus-independent focus paths (the
  // Cmd/Ctrl+L shortcut) reach it in the rich path, where `textareaRef` stays
  // null. The editor registers `null` on unmount, so the shortcut can never
  // call into a destroyed editor.
  const richFocusRef = useRef<(() => void) | null>(null)
  // Stable identity so the mention editor's registration effect only reruns
  // when the editor instance itself changes, not on every parent render.
  const registerRichFocus = useCallback((focus: (() => void) | null) => {
    richFocusRef.current = focus
  }, [])
  const { fileInputRef, folderInputRef, dragOver, handleFileChange, handleFolderChange, handlePaste, ingestPastedFiles, handleDragEnter, handleDragLeave, handleDragOver, handleDrop } = useComposerFileIntake({ onAttach, onAttachFolder, accept, onRejectFiles, pendingFiles })

  const setText = useCallback(
    (next: string) => {
      if (!isControlled) setInternal(next)
      onValueChange?.(next)
    },
    [isControlled, onValueChange],
  )

  // Capture stays shared; an optional provider adds transcription without
  // replacing the host's existing audio callback.
  const [dictateError, setDictateError] = useState<string | null>(null)
  const [dictationBusy, setDictationBusy] = useState(false)
  const transcriptionRef = useRef<AbortController | null>(null)
  const handleDictateError = useCallback(
    (message: string) => {
      setDictateError(message)
      onDictateError?.(message)
    },
    [onDictateError],
  )
  const cancelTranscription = useCallback(() => {
    transcriptionRef.current?.abort()
    transcriptionRef.current = null
    setDictationBusy(false)
  }, [])
  useEffect(() => () => {
    transcriptionRef.current?.abort()
    transcriptionRef.current = null
  }, [])
  const handleDictated = useCallback(
    (audio: DictationAudio) => {
      setDictateError(null)
      onDictate?.(audio)
      if (!voice) return
      const controller = new AbortController()
      transcriptionRef.current = controller
      setDictationBusy(true)
      void voice.provider.transcribe({ audio: audio.blob, language: voice.language, signal: controller.signal }).then(result => {
        if (transcriptionRef.current !== controller) return
        const transcript = result.text.trim()
        if (!transcript) throw new Error('empty transcript')
        setText(appendDictatedText(textRef.current, transcript))
      }).catch(() => {
        if (transcriptionRef.current !== controller || controller.signal.aborted) return
        handleDictateError('Dictation could not be transcribed. Try again or type your message.')
      }).finally(() => {
        if (transcriptionRef.current !== controller) return
        transcriptionRef.current = null
        setDictationBusy(false)
      })
    },
    [handleDictateError, onDictate, setText, voice],
  )
  const capturedDictation = useDictation({ onDictate: handleDictated, onError: handleDictateError })
  const dictation = {
    ...capturedDictation,
    enabled: Boolean(onDictate || voice),
    busy: dictationBusy,
    cancelTranscription,
  }

  // Keep the textarea height in sync with the content for BOTH typed and
  // external (controlled) value changes — one effect covers both paths. It also
  // reruns when the bounds move: `rows` is what `scrollHeight` resolves the
  // measurement against, so a changed `minRows` that did not re-measure would
  // strand the previous inline height.
  const fitInputHeight = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`
  }, [maxHeight])
  useEffect(fitInputHeight, [text, fitInputHeight, minRows])

  // Adopt a one-shot seed. Applies only when the `seed` PROP transitions to a
  // new string (host sets it → consumed here → host clears it via
  // onSeedApplied), so an unstable callback identity re-running this effect
  // can never re-apply a still-set seed over the user's typing. Like
  // `initialValue`, the seed is honored ONLY in uncontrolled mode — a
  // controlled host drives its own `value` (which would shadow `setText`), so
  // it seeds by updating that state itself.
  const prevSeedRef = useRef<string | null>(null)
  const pendingCaretRef = useRef<string | null>(null)
  useEffect(() => {
    const prev = prevSeedRef.current
    prevSeedRef.current = seed ?? null
    if (seed == null || seed === prev || isControlled) return
    setText(seed)
    onSeedApplied?.()
    const el = textareaRef.current
    if (el && el.value === seed) {
      // The DOM already shows the seed — setText was a no-op (the user had
      // typed the exact string), so no re-render is coming and the [text]
      // effect below won't fire. Position the caret now instead of leaving a
      // stranded pendingCaretRef.
      el.focus()
      el.setSelectionRange(seed.length, seed.length)
    } else {
      // Defer caret positioning until the seeded value renders (see below).
      pendingCaretRef.current = seed
    }
  }, [seed, setText, onSeedApplied, isControlled])

  // Focus + caret-to-end AFTER the seeded value has rendered into the DOM —
  // setSelectionRange in the applying effect would run against the pre-render
  // value and clamp the caret to the old text's length.
  useEffect(() => {
    if (pendingCaretRef.current == null || pendingCaretRef.current !== text)
      return
    pendingCaretRef.current = null
    const el = textareaRef.current
    if (!el) return
    el.focus()
    el.setSelectionRange(text.length, text.length)
  }, [text])

  // A ready file counts as sendable content even without a `part`: store-backed
  // attachments (`useComposerAttachments`) carry no prompt part — their
  // references ride the turn body's `attachments` field — but a file-only
  // message must still be sendable. `canSubmitAttachmentsOnly` widens that to a
  // file of ANY status, so an in-flight upload leaves the control live and the
  // host's handler decides what to do about it.
  const sendableFiles = canSubmitAttachmentsOnly
    ? pendingFiles
    : pendingFiles.filter((f) => f.status === 'ready')
  const hasSendable = text.trim().length > 0 || sendableFiles.length > 0 || Boolean(selectedSkillId)
  // Streaming blocks a send unless the host queues turns. The button still
  // shows Stop while streaming, so `canSubmitWhileBusy` opens Enter, not a
  // second visible control.
  // `sendWhileStreaming` keeps Send beside Stop: a message to the running turn needs words.
  const steering = isStreaming && sendWhileStreaming
  const sendBlockedByStream = isStreaming && !canSubmitWhileBusy && !sendWhileStreaming
  const effectiveSendDisabled = sendDisabled || dictationBusy
  const canSend = (steering ? text.trim().length > 0 : hasSendable) && !sendBlockedByStream && !disabled && !effectiveSendDisabled
  const canStopAndSend = steering && Boolean(onStopAndSend) && text.trim().length > 0 && !disabled && !effectiveSendDisabled

  const { failedSend, setFailedSend, send, retryFailedSend, stopAndSend } = useComposerSend({ text, textRef, textareaRef, setText, pendingFiles, sendFailureMessage, sendBlockedByStream, disabled, sendDisabled: effectiveSendDisabled || (steering && !text.trim()), canSubmitAttachmentsOnly, onSend, onSendParts, onSendFailed, clearOnSend, attachmentsNotReadyMessage, selectedSkillId, onStopAndSend })

  // Keep the keyboard action without reserving a permanent row for it.
  // Depends on mention PRESENCE, not identity: hosts build the prop object
  // inline per render, and only the mode switch changes which input to focus.
  const mentionEnabled = mention != null
  useEffect(() => {
    if (!focusShortcut || disabled) return
    function onKeyDown(e: globalThis.KeyboardEvent) {
      // An editor or a remote desktop on the page may have used the key already.
      if (e.defaultPrevented) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
        if (mentionEnabled) {
          const focus = richFocusRef.current
          e.preventDefault()
          if (focus) focus()
          else textareaRef.current?.focus()
        } else {
          e.preventDefault()
          textareaRef.current?.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [focusShortcut, disabled, mentionEnabled])

  const { cardRef, slashPanelRef, slashListId, setMentionSuggestionOpen, slashActiveIndex, slashOpen, slashFiltered, skillQuery, hasSkills, setSlashActive, pickSlash, handleSlashKeyDown } = useComposerCommands({ text, textRef, setText, mention, slashCommands, eligibleSkills, onSelectedSkillChange })
  // The shared frame puts a one-line draft on the buttons' row and a longer one above them, with
  // different padding and wrapping, so the height is fitted again whenever it switches.
  useEffect(() => {
    const card = cardRef.current
    if (!card || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(fitInputHeight)
    observer.observe(card, { attributes: true, attributeFilter: ['data-expanded'] })
    return () => observer.disconnect()
  }, [cardRef, fitInputHeight])

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Respect IME composition — Enter commits the candidate, it doesn't send.
    if (e.nativeEvent.isComposing) return
    if (handleSlashKeyDown(e)) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  const folderChips = pendingFiles.filter((f) => f.kind === 'folder')
  const fileChips = pendingFiles.filter((f) => f.kind !== 'folder')
  // The plain field and the mention editor's fallback share sizing, focus and paste behavior.
  const inputMinHeight = minRows * LINE_HEIGHT + TEXTAREA_PADDING_Y
  const inputProps = {
    ref: textareaRef,
    onKeyDown: handleKeyDown,
    onPaste: onAttach ? handlePaste : undefined,
    disabled,
    autoFocus,
    rows: minRows,
    // One row needs no floor: the shared frame sizes a single line so its text sits on the buttons' centre line.
    style: minRows > 1 ? { minHeight: inputMinHeight, maxHeight } : { maxHeight },
    'aria-label': 'Message input',
    'data-composer-input': true,
    className: 'w-full resize-none bg-transparent px-1.5 py-1 text-[length:var(--type-composer,20px)] leading-7 text-foreground placeholder:text-muted-foreground disabled:opacity-50',
  }
  const textareaInput = (
    <textarea {...inputProps} value={text} onChange={(e) => setText(e.target.value)}
      placeholder={placeholder}
    />
  )
  const openFilePicker = () => {
    if (!disabled) fileInputRef.current?.click()
  }
  const customAttach = onAttach && renderAttachButton?.({ openFilePicker, disabled })
  const attachActions = [
    ...(onAttach && customAttach == null ? [{
      id: 'files', label: onAttachFolder ? 'Files and photos' : 'Attach files', icon: <PaperclipGlyph className="size-4" />,
      disabled, onSelect: openFilePicker,
    }] : []),
    ...(onAttachFolder ? [{
      id: 'folder', label: 'Folder', icon: <FolderGlyph className="size-4" />,
      disabled, onSelect: () => folderInputRef.current?.click(),
    }] : []),
  ]
  const filePicker = (onAttach || onAttachFolder) && <>
    {customAttach}
    {attachActions.length > 0 && <fieldset className="contents" disabled={disabled}>
      <ComposerAttachMenu actions={attachActions} />
    </fieldset>}
    {onAttach && <input ref={fileInputRef} type="file" multiple disabled={disabled}
      className="hidden" accept={accept} onChange={handleFileChange} />}
    {onAttachFolder && <input ref={folderInputRef} type="file" multiple disabled={disabled}
      className="hidden" onChange={handleFolderChange} {...{ webkitdirectory: '' }} />}
  </>

  return { className, focusWithin, onAttach, handleDragEnter, handleDragLeave, handleDragOver,
    handleDrop, dragOver, dropTitle, dropDescription, controls, dictateError,
    setDictateError, failedSend, setFailedSend, retryFailedSend, sendBlockedByStream, disabled,
    selectedSkillId, eligibleSkills, onSelectedSkillChange, contextItems, pendingFiles, renderPendingFiles, folderChips,
    fileChips, onRetryFile, onRemoveFile, cardRef, floating, mention, inputProps, textareaInput, MentionEditor,
    text, setText, send, placeholder, autoFocus, inputMinHeight, maxHeight, registerRichFocus,
    handleSlashKeyDown, setMentionSuggestionOpen, slashOpen, slashListId, slashFiltered,
    slashActiveIndex, ingestPastedFiles, filePicker, trailing, dictation, isStreaming, runningStatus,
    twoRows, oneRowWhileEmpty: oneRowWhileEmpty && !dictationBusy, sendVariant, onCancel, canSend, sendLabel, sendTone, textareaRef, slashPanelRef, skillQuery,
    hasSkills, setSlashActive, pickSlash, steering, stopAndSend, canStopAndSend,
    showStopAndSend: steering && Boolean(onStopAndSend) }
}

type ChatComposerViewState = ReturnType<typeof useChatComposerViewState>

export function ChatComposer(props: ChatComposerProps) {
  const view = useChatComposerViewState(props)
  return <ChatComposerView {...view} />
}

function ChatComposerView(view: ChatComposerViewState) {
  const {
    className, focusWithin, onAttach, handleDragEnter, handleDragLeave, handleDragOver, handleDrop,
    dragOver, dropTitle, dropDescription, controls, dictateError, setDictateError,
    failedSend, setFailedSend, retryFailedSend, sendBlockedByStream, disabled, selectedSkillId,
    eligibleSkills, onSelectedSkillChange, contextItems, pendingFiles, folderChips, fileChips,
    onRetryFile, onRemoveFile, cardRef, floating, mention, text, setText, send, filePicker,
    isStreaming, runningStatus, onCancel, canSend, slashOpen, slashListId, slashActiveIndex,
    slashFiltered, textareaRef, slashPanelRef, skillQuery, hasSkills, setSlashActive, pickSlash,
  } = view
  const layout: Pick<ChatComposerProps, 'twoRows' | 'oneRowWhileEmpty'> = {
    twoRows: view.twoRows, oneRowWhileEmpty: view.oneRowWhileEmpty,
  }
  const frameProps = { ref: cardRef, className: floating ? 'shadow-raised' : undefined, 'data-testid': 'composer-card' }
  return (
    <div
      className={`relative ${className ?? ''}`}
      onFocus={focusWithin}
      onDragEnter={onAttach ? handleDragEnter : undefined}
      onDragLeave={onAttach ? handleDragLeave : undefined}
      onDragOver={onAttach ? handleDragOver : undefined}
      onDrop={onAttach ? handleDrop : undefined}
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/50 bg-card">
          <div className="text-center">
            <span className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <UploadGlyph className="h-5 w-5" />
            </span>
            <p className="text-sm font-semibold text-foreground">{dropTitle}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{dropDescription}</p>
          </div>
        </div>
      )}



      {dictateError && (
        <div
          role="alert"
          data-testid="composer-dictate-error"
          className="mb-2 flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <span className="min-w-0 flex-1">{dictateError}</span>
          <button
            type="button"
            aria-label="Dismiss dictation error"
            onClick={() => setDictateError(null)}
            className="shrink-0 font-medium underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
          >
            Dismiss
          </button>
        </div>
      )}

      {failedSend && (
        <div
          role="alert"
          data-testid="composer-send-error"
          className="mb-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1">{failedSend.message}</span>
            <button
              type="button"
              aria-label="Dismiss send error"
              onClick={() => setFailedSend(null)}
              className="shrink-0 font-medium underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
            >
              Dismiss
            </button>
          </div>
          {/* The draft is only held here when it could NOT go back in the box —
              the user typed a replacement. Showing the bytes is what makes the
              message recoverable by hand even if Retry keeps failing. */}
          {!failedSend.restored && (
            <div className="mt-1.5">
              <p
                data-testid="composer-unsent-draft"
                className="max-h-20 overflow-y-auto whitespace-pre-wrap rounded-lg border border-destructive/30 bg-card px-2 py-1 text-foreground"
              >
                {failedSend.text}
              </p>
              <button
                type="button"
                aria-label="Retry sending the unsent message"
                onClick={retryFailedSend}
                disabled={sendBlockedByStream || disabled}
                className="mt-1.5 font-medium underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
              >
                Retry
              </button>
            </div>
          )}
        </div>
      )}

      {contextItems.length > 0 && (
        <div aria-label="Message context" className="mb-2 flex min-w-0 flex-wrap gap-1.5">
          {contextItems.map((item) => (
            <span
              key={item.id}
              className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs text-primary"
            >
              {item.icon && (
                <span className="shrink-0" aria-hidden>
                  {item.icon}
                </span>
              )}
              <span className="min-w-0 truncate">{item.label}</span>
              {item.onRemove && (
                <button
                  type="button"
                  aria-label={`Remove context ${item.label}`}
                  onClick={item.onRemove}
                  className="shrink-0 rounded p-0.5 text-primary/70 transition hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <CloseGlyph className="h-3 w-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <ComposerFrame {...layout} value={text} onValueChange={setText} onSend={send} canSend={canSend}
        rootProps={frameProps}
        placeholder={view.placeholder} inputProps={view.inputProps}
        editor={mention && <ComposerEditor {...view} />}
        running={isStreaming ? { status: runningStatus, onStop: () => onCancel?.() } : undefined}
        attachMenu={filePicker}
        attachments={(selectedSkillId || pendingFiles.length > 0) ? <>
          {selectedSkillId && (
            <div aria-label="Selected skill" className="mb-2 flex min-w-0 flex-wrap gap-1.5">
              <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs text-primary">
                <span className="min-w-0 truncate">Skill: {eligibleSkills.find((skill) => skill.id === selectedSkillId)?.name ?? selectedSkillId}</span>
                {onSelectedSkillChange && (
                  <button
                    type="button"
                    aria-label="Remove selected skill"
                    onClick={() => onSelectedSkillChange(null)}
                    className="shrink-0 rounded p-0.5 text-primary/70 transition hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <CloseGlyph className="h-3 w-3" />
                  </button>
                )}
              </span>
            </div>
          )}
          {pendingFiles.length > 0 && (view.renderPendingFiles
            ? view.renderPendingFiles(pendingFiles)
            : <ComposerPendingFileChips folderChips={folderChips}
                fileChips={fileChips} onRetryFile={onRetryFile} onRemoveFile={onRemoveFile} />)}
        </> : undefined}
        controls={<div data-testid="composer-controls" className={`composer-controls flex min-w-min has-[.tc-control]:min-w-0 flex-1 flex-wrap items-center gap-1.5 ${view.twoRows ? '[&>*]:ml-0' : ''}`}>
          {controls}
        </div>}
        actionLabel={view.sendLabel} stopLabel="Stop response" actionTone={view.sendTone} showActionLabel={view.sendVariant === 'pill'}
        // UI 12.0.71 passes only the primary button.
        actions={(primary: ReactNode, box?: { resting: boolean }) =>
          <ComposerActions {...view} primary={primary} resting={box?.resting ?? false} />}
      />

      {/* The slash menu ports through PopoverSurface like every canonical
          popover: the composer docks inside horizontally scrolling rails, and
          an in-place panel there is a panel the host clips away. It anchors
          to the current input card and opens above. Focus never leaves the input —
          rows are mousedown-swallowed so a click can't blur it. */}
      <PopoverSurface
        open={slashOpen}
        id={slashListId}
        role="listbox"
        triggerRef={mention ? cardRef : textareaRef}
        panelRef={slashPanelRef}
        className={`w-80 overflow-y-auto rounded-xl border border-card-edge bg-popover p-1 ${OVERLAY_SHADOW}`}
      >
        <div className="max-h-80 overflow-y-auto overscroll-contain">
          {slashFiltered.length === 0 && (
            <div className="px-3 py-4 text-center text-sm text-muted-foreground">
              {skillQuery !== undefined ? 'No matching skills' : hasSkills ? 'No matching commands or skills' : 'No matching commands'}
            </div>
          )}
          {slashFiltered.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={index === slashActiveIndex}
              id={`${slashListId}-${index}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setSlashActive(index)}
              onClick={() => pickSlash(item.id)}
              className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-left text-sm transition ${POPOVER_OPTION_FOCUS} ${
                index === slashActiveIndex ? 'bg-accent' : 'hover:bg-accent'
              }`}
            >
              <span className="shrink-0 font-medium text-foreground">{item.label}</span>
              <span className="truncate text-xs text-muted-foreground">{item.description}</span>
            </button>
          ))}
        </div>
      </PopoverSurface>

    </div>
  )
}

function ComposerPendingFileChips({ folderChips, fileChips, onRetryFile,
  onRemoveFile }: Pick<ChatComposerViewState, "folderChips" | "fileChips" | "onRetryFile" | "onRemoveFile">) {
  return (<div className="mb-2 flex flex-wrap gap-1.5">
          {[...folderChips, ...fileChips].map((f) => {
            const isError = f.status === 'error'
            return (
              <span
                key={f.id}
                title={isError ? f.errorMessage : undefined}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
                  isError
                    ? 'border-destructive/40 text-destructive'
                    : 'border-border bg-secondary text-foreground'
                } ${f.status === 'pending' ? 'opacity-60' : ''}`}
              >
                {/* A thumbnail identifies a pasted screenshot that the
                    auto-generated name cannot. Folders never have one. */}
                {f.kind !== 'folder' && f.previewUrl ? (
                  <img src={f.previewUrl} alt="" className="h-8 w-8 shrink-0 rounded object-cover" />
                ) : f.kind === 'folder' ? (
                  <FolderGlyph className="h-3 w-3 shrink-0" />
                ) : (
                  <PaperclipGlyph className="h-3 w-3 shrink-0" />
                )}
                <span className="max-w-[150px] truncate">{f.name}</span>
                {f.fileCount !== undefined && <span className="text-muted-foreground">({f.fileCount})</span>}
                {f.status === 'uploading' && (
                  <span className="h-3 w-3 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                )}
                {isError && f.errorMessage && (
                  <span className="max-w-[150px] truncate text-destructive/80">{f.errorMessage}</span>
                )}
                {isError && onRetryFile && (
                  <button
                    type="button"
                    aria-label={`Retry upload ${f.name}`}
                    onClick={() => onRetryFile(f.id)}
                    className="rounded p-0.5 text-muted-foreground transition hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <RetryGlyph className="h-3 w-3" />
                  </button>
                )}
                {onRemoveFile && (
                  <button
                    type="button"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => onRemoveFile(f.id)}
                    className="rounded p-0.5 text-muted-foreground transition hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <CloseGlyph className="h-3 w-3" />
                  </button>
                )}
              </span>
            )
          })}
        </div>)
}

function ComposerEditor({ mention, textareaInput, MentionEditor, text, setText, send, placeholder,
  disabled, autoFocus, inputMinHeight, maxHeight, registerRichFocus, handleSlashKeyDown,
  setMentionSuggestionOpen, slashOpen, slashListId, slashFiltered, slashActiveIndex,
  onAttach, ingestPastedFiles }: ChatComposerViewState) {
  if (!mention) return textareaInput
  return (
    <LazyLoadBoundary renderFailure={() => (
      <>
        {textareaInput}
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          Mentions are unavailable. You can still send.
        </div>
      </>
    )}>
      <Suspense fallback={textareaInput}>
        <MentionEditor
          value={text}
          onChange={setText}
          onSubmit={send}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          minHeight={inputMinHeight}
          maxHeight={maxHeight}
          mention={mention}
          fallback={textareaInput}
          registerFocus={registerRichFocus}
          onComposerKeyDown={handleSlashKeyDown}
          onMentionMenuOpenChange={setMentionSuggestionOpen}
          slashListId={slashOpen ? slashListId : undefined}
          slashActiveId={slashFiltered[slashActiveIndex] ? `${slashListId}-${slashActiveIndex}` : undefined}
          onPasteFiles={onAttach ? ingestPastedFiles : undefined}
        />
      </Suspense>
    </LazyLoadBoundary>
  )
}

function ComposerActions({ twoRows, resting, trailing, dictation, disabled, isStreaming, primary,
  showStopAndSend, stopAndSend, canStopAndSend, steering, send, canSend, sendLabel
}: ChatComposerViewState & { primary: ReactNode; resting: boolean }) {
  return (
    <div data-testid="composer-actions" className={`ml-auto flex min-w-0 max-w-full flex-wrap justify-end ${twoRows ? 'items-center gap-1' : 'items-end gap-2'}`}>
      {trailing && (
        <div data-testid="composer-trailing" className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          {trailing}
        </div>
      )}
      {/* Dictation sits beside Send: it produces input, like typing. The
          button renders only when the host takes audio AND the browser can
          record — a dead mic is worse than no mic. While recording, the
          elapsed seconds (not the pulsing dot, which reduced motion
          collapses) are the signal, and the stop control is never
          disabled: a `disabled` flip mid-capture must not strand the mic. */}
      {dictation.enabled && dictation.supported ? (
        dictation.busy ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            <span role="status" className="text-xs text-muted-foreground">Transcribing…</span>
            <button
              type="button"
              onClick={dictation.cancelTranscription}
              aria-label="Cancel transcription"
              title="Cancel transcription"
              className="shrink-0 rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <CloseGlyph className="h-4 w-4" />
            </button>
          </div>
        ) : dictation.recording ? (
          // Open, as a menu is: the frame keeps the rows it has, so Stop stands where the microphone was pressed.
          <div data-state="open" className="flex shrink-0 items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-destructive" />
            <span
              aria-hidden="true"
              data-testid="composer-dictate-elapsed"
              className="text-xs tabular-nums text-muted-foreground"
            >
              {formatDictationElapsed(dictation.elapsedSeconds)}
            </span>
            <span role="status" className="sr-only">
              Recording
            </span>
            <button
              type="button"
              onClick={dictation.stop}
              aria-label="Stop dictation"
              title="Stop dictation"
              className="shrink-0 rounded-lg p-2 text-destructive transition hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <StopGlyph className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={dictation.start}
            disabled={disabled}
            aria-label="Dictate message"
            title="Dictate message"
            className={twoRows ? 'tc-tool' : 'shrink-0 rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring'}
          >
            <MicGlyph className="h-4 w-4" />
          </button>
        )
      ) : null}

      {primary}
      {/* Both act on words, and a box at rest has none. */}
      {showStopAndSend && !resting ? (
        <button
          type="button"
          onClick={stopAndSend}
          disabled={!canStopAndSend}
          aria-label="Stop and send"
          title="Stop the current step and send this message instead"
          className="inline-flex h-[var(--control-height-sm,2rem)] shrink-0 items-center rounded-full border border-border px-3 text-sm font-medium text-foreground transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Stop and send
        </button>
      ) : null}
      {isStreaming && steering && !resting && (
        <button type="button" onClick={send} aria-label={sendLabel} disabled={!canSend} className="tc-control">{sendLabel}</button>
      )}
    </div>
  )
}
