/**
 * The photos on this device that the KP has not confirmed yet, in IndexedDB – so a reload, a
 * closed tab or a tab the phone dropped loses none (`components/reko/photo-upload.tsx`).
 *
 *   const kept = await keepPhoto({ id, scope, name, file })   // false: only in memory
 *   const filename = await sendOnce(id, () => upload(…))      // confirmed: the entry goes
 *   const waiting = await keptPhotos(scope)                    // when the form opens again
 *   await forgetPhoto(id)                                      // «Verwerfen»
 *
 * `scope` is door, Einsatz and person (`PhotoTransport.scope`), never a token. Nothing here
 * throws for a storage that is full, blocked or missing: the photo then lives in memory only.
 */

const DB_NAME = 'kp-rueck-photos'
const STORE = 'waiting'

/** An entry nobody came back for goes after this. */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000

/** A storage that does not answer must not hold the photo back from being sent. */
const STORAGE_TIMEOUT_MS = 5000

/** How long a send waits for the same photo in another tab – a dropped tab can hold its lock. */
const OTHER_TAB_TIMEOUT_MS = 60_000

export interface WaitingPhoto {
  /** The device's own id for the photo; the server knows a repeat by it. */
  id: string
  /** The camera's file name, for the row. */
  name: string
  file: File
}

/** Bytes instead of a Blob: WebKit refuses Blobs in a private window. */
interface StoredPhoto {
  id: string
  scope: string
  name: string
  bytes: ArrayBuffer
  savedAt: number
}

let connection: Promise<IDBDatabase> | null = null

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'id' })
      store.createIndex('scope', 'scope')
      store.createIndex('savedAt', 'savedAt')
    }
    request.onerror = () => reject(request.error ?? new Error('IndexedDB'))
    request.onsuccess = () => {
      const db = request.result
      db.onclose = () => { connection = null }
      const expired = db.transaction(STORE, 'readwrite').objectStore(STORE)
        .index('savedAt').openCursor(IDBKeyRange.upperBound(Date.now() - MAX_AGE_MS))
      expired.onsuccess = () => {
        expired.result?.delete()
        expired.result?.continue()
      }
      resolve(db)
    }
  })
}

/** One transaction; resolves with its request's result once it is on the disk. */
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const attempt = async () => {
    const db = await (connection ??= openStore())
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode, { durability: 'strict' })
      const request = work(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB'))
    })
  }
  const attempts = async () => {
    const reused = connection !== null
    try {
      return await attempt()
    } catch (error) {
      connection = null
      // iOS drops the connection of a page in the background: once more on a new one.
      if (!reused) throw error
      return await attempt()
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const silent = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('IndexedDB does not answer')), STORAGE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([attempts(), silent])
  } finally {
    clearTimeout(timer)
  }
}

/** Store the photo. False when this device cannot: the caller must not promise anything. */
export async function keepPhoto({ id, scope, name, file }: WaitingPhoto & { scope: string }): Promise<boolean> {
  try {
    const photo: StoredPhoto = { id, scope, name, bytes: await file.arrayBuffer(), savedAt: Date.now() }
    await transact('readwrite', store => store.put(photo))
    return true
  } catch (error) {
    console.error('Photo not kept on this device:', error)
    return false
  }
}

/** What waits for this door, Einsatz and person, oldest first. */
export async function keptPhotos(scope: string): Promise<WaitingPhoto[]> {
  try {
    const stored = await transact<StoredPhoto[]>('readonly', store => store.index('scope').getAll(scope))
    return stored
      .sort((a, b) => a.savedAt - b.savedAt)
      .map(({ id, name, bytes }) => ({ id, name, file: new File([bytes], name, { type: 'image/jpeg' }) }))
  } catch (error) {
    console.error('Waiting photos not readable:', error)
    return []
  }
}

/** The photo is at the KP, or the crew gave up on it. */
export async function forgetPhoto(id: string): Promise<void> {
  try {
    await transact('readwrite', store => store.delete(id))
  } catch (error) {
    // It is sent again when the form opens next, and the server knows it by its id.
    console.error('Waiting photo not removed:', error)
  }
}

/** The uploads this page has on their way: a form that opened again joins the closed one's. */
const onTheirWay = new Map<string, Promise<string>>()

/**
 * Send a photo unless this page is sending it already – then its answer counts here too.
 * Another tab's upload of the same photo is waited for. Resolves with the server's filename.
 */
export function sendOnce(id: string, send: () => Promise<string>): Promise<string> {
  const running = onTheirWay.get(id)
  if (running) return running
  const upload = afterOtherTabs(id, send)
    .then(filename => {
      void forgetPhoto(id)
      return filename
    })
    .finally(() => onTheirWay.delete(id))
  onTheirWay.set(id, upload)
  return upload
}

async function afterOtherTabs(id: string, send: () => Promise<string>): Promise<string> {
  let started = false
  try {
    return await navigator.locks.request(`photo-${id}`, { signal: AbortSignal.timeout(OTHER_TAB_TIMEOUT_MS) }, () => {
      started = true
      return send()
    })
  } catch (error) {
    if (started) throw error
    // No locks (plain http, an old browser), or the other tab never let go.
    return send()
  }
}
