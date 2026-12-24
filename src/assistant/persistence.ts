/**
 * Thread-id persistence for the assistant panel. Only the opaque server thread
 * id is kept in localStorage so a reload continues the same server-side
 * conversation. The message transcript is deliberately NOT cached: it can
 * contain workflow definitions, integration data, or pasted secrets, and
 * localStorage survives logout and is readable by any script on the origin —
 * caching it would be a privacy regression on shared devices.
 *
 * The visible transcript is instead rehydrated from the server on load (the
 * `GET /assistant/threads/:id/messages` endpoint, called by `useAssistantChat`),
 * keyed by this persisted thread id — so a reload restores the prior
 * conversation without ever caching its contents locally.
 *
 * Keyed by user id so two accounts on one browser never share a thread.
 * Anonymous (null-user) sessions are NOT persisted — otherwise every
 * unauthenticated visitor on a shared device would read the same "anon" thread.
 *
 * One exception holds words, and only while the person is away paying: from
 * pressing "Add credits" until a message is answered, leaving the page keeps the
 * composer's unsent words in this tab's sessionStorage, and showing it again
 * deletes them (see {@link saveDraft}).
 */

const VERSION = "v1";

interface PersistedThread {
  threadId: string | null;
  /** The user's last-selected model slug — a non-sensitive UI preference, so
   *  unlike the transcript it is safe to cache. null → use the server default. */
  model: string | null;
}

/** Storage key for a signed-in user, or null for an anonymous session (which is
 *  never persisted). */
function keyFor(userId: string | null): string | null {
  return userId ? `assistant:${VERSION}:${userId}` : null;
}

export function loadThread(userId: string | null): PersistedThread {
  const key = keyFor(userId);
  if (!key) return { threadId: null, model: null };
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { threadId: null, model: null };
    const parsed = JSON.parse(raw) as Partial<PersistedThread>;
    return {
      threadId: typeof parsed.threadId === "string" ? parsed.threadId : null,
      model: typeof parsed.model === "string" ? parsed.model : null,
    };
  } catch {
    return { threadId: null, model: null };
  }
}

export function saveThread(
  userId: string | null,
  thread: PersistedThread,
): void {
  const key = keyFor(userId);
  if (!key) return;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ threadId: thread.threadId, model: thread.model }),
    );
  } catch {
    // Storage unavailable (private mode, quota) — persistence is best-effort.
  }
}

const DRAFT_PREFIX = `assistant:${VERSION}:draft:`;
/** A copy older than this is not put back. */
const DRAFT_MAX_AGE_MS = 60 * 60 * 1000;

/** A send the server refused. The same words sent again on the same thread
 *  keep its turn key, so a turn the server had already stored is run in place
 *  rather than stored twice. */
export interface RefusedTurn {
  text: string;
  threadId: string | null;
  turnKey: string;
}

/** The composer's unsent words, and the refused turn they are when unchanged. */
export interface Draft {
  text: string;
  refused: RefusedTurn | null;
}

interface SavedDraft {
  text: string;
  savedAt: number;
  /** Opaque ids only: the refused turn's words are `text` itself. */
  turnKey?: string;
  threadId?: string | null;
}

/** Keep one user's unsent words for this tab while they leave to pay. An empty
 *  box is kept too: it says the person is still on their way to paying. */
export function saveDraft(userId: string, { text, refused }: Draft): void {
  clearDrafts();
  const saved: SavedDraft = {
    text,
    savedAt: Date.now(),
    ...(refused?.text === text.trim()
      ? { turnKey: refused.turnKey, threadId: refused.threadId }
      : {}),
  };
  try {
    sessionStorage.setItem(`${DRAFT_PREFIX}${userId}`, JSON.stringify(saved));
  } catch {
    // Storage unavailable: the words last as long as the page does.
  }
}

/** What this user left in this tab, or null when they did not leave to pay.
 *  Reading leaves the copy in place, so a render may call it twice; the caller
 *  clears it once the page has the words. */
export function loadDraft(userId: string | null): Draft | null {
  if (!userId) return null;
  try {
    const raw = sessionStorage.getItem(`${DRAFT_PREFIX}${userId}`);
    if (!raw) return null;
    const { text, savedAt, turnKey, threadId } = JSON.parse(raw) as Partial<SavedDraft>;
    if (typeof text !== "string" || typeof savedAt !== "number") return null;
    if (Date.now() - savedAt > DRAFT_MAX_AGE_MS) return null;
    return {
      text,
      refused: turnKey
        ? { text: text.trim(), threadId: threadId ?? null, turnKey }
        : null,
    };
  } catch {
    return null;
  }
}

/** Delete every user's copy in this tab. */
export function clearDrafts(): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(DRAFT_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable: nothing was kept.
  }
}
