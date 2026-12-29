/**
 * The photos on this device that the KP has not confirmed yet, in IndexedDB – so a reload, a
 * closed tab or a tab the phone dropped loses none (`components/reko/photo-upload.tsx`).
 *
 *   const kept = await keepPhoto({ id, scope, name, file })   // false: only in memory
 *   const filename = await sendOnce(id, () => upload(…), kept) // confirmed: the entry goes
 *   const waiting = await keptPhotos(scope)                    // when the form opens again
 *   const discarded = await discardPhoto(id)                   // «Verwerfen»
 *
 * `scope` is door, Einsatz and person (`PhotoTransport.scope`), never a token. Nothing here
 * throws for a storage that is full, blocked or missing: the photo then lives in memory only.
 */

const DB_NAME = 'kp-rueck-photos'
const STORE = 'waiting'

/** An entry nobody came back for goes after this. Long, because the KP can end the access of the
 *  phones (48 h after archiving) and open the Ereignis again weeks later. */
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000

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

/** What «Verwerfen» leaves of a photo until it expires, so that no other tab sends its copy. An
 *  entry that is only missing says nothing: the browser may have cleared its storage. */
interface DiscardedPhoto {
  id: string
  discarded: true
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

/** The storage let a request run into its time limit and has answered none since. What holds a
 *  photo back from being sent does not ask it then, so a hanging storage costs its limit once. */
let silent = false

/** One transaction; resolves with its request's result once it is on the disk. */
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  let abandoned = false
  let transaction: IDBTransaction | undefined
  const attempt = async () => {
    const db = await (connection ??= openStore())
    if (abandoned) throw new Error('IndexedDB answered too late')
    const running = (transaction = db.transaction(STORE, mode, { durability: 'strict' }))
    return new Promise<T>((resolve, reject) => {
      const request = work(running.objectStore(STORE))
      running.oncomplete = () => resolve(request.result)
      running.onabort = () => reject(running.error ?? new Error('IndexedDB'))
    })
  }
  const attempts = async () => {
    const reused = connection !== null
    try {
      return await attempt()
    } catch (error) {
      if (abandoned) throw error
      connection = null
      // iOS drops the connection of a page in the background: once more on a new one.
      if (!reused) throw error
      return await attempt()
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeLimit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abandoned = true
      silent = true
      connection = null
      reject(new Error('IndexedDB does not answer'))
      try {
        // The caller goes on as if nothing was written: nothing may land later.
        transaction?.abort()
      } catch {
        // Finished in this moment.
      }
    }, STORAGE_TIMEOUT_MS)
  })
  try {
    const result = await Promise.race([attempts(), timeLimit])
    silent = false
    return result
  } finally {
    clearTimeout(timer)
  }
}

/** Store the photo. False when this device cannot: the caller must not promise anything. */
export async function keepPhoto({ id, scope, name, file }: WaitingPhoto & { scope: string }): Promise<boolean> {
  if (silent) return false
  try {
    const photo: StoredPhoto = { id, scope, name, bytes: await file.arrayBuffer(), savedAt: Date.now() }
    await transact('readwrite', store => store.put(photo))
    return true
  } catch (error) {
    console.error('Photo not kept on this device:', error)
    return false
  }
}

/** What waits for this door, Einsatz and person, oldest first. Null when the storage could not
 *  be read: ask again later. */
export async function keptPhotos(scope: string): Promise<WaitingPhoto[] | null> {
  try {
    const stored = await transact<StoredPhoto[]>('readonly', store => store.index('scope').getAll(scope))
    return stored
      .sort((a, b) => a.savedAt - b.savedAt)
      .map(({ id, name, bytes }) => ({ id, name, file: new File([bytes], name, { type: 'image/jpeg' }) }))
  } catch (error) {
    console.error('Waiting photos not readable:', error)
    return null
  }
}

/** How many photos wait on this device, whoever took them. Null when the storage could not be read. */
export async function countKeptPhotos(): Promise<number | null> {
  try {
    const stored = await transact<(StoredPhoto | DiscardedPhoto)[]>('readonly', store => store.getAll())
    return stored.filter(photo => !('discarded' in photo)).length
  } catch (error) {
    console.error('Waiting photos not readable:', error)
    return null
  }
}

/** The crew gave up on the photo. False when it is still on the device and would be sent. */
export async function discardPhoto(id: string): Promise<boolean> {
  try {
    const discarded: DiscardedPhoto = { id, discarded: true, savedAt: Date.now() }
    await transact('readwrite', store => store.put(discarded))
    return true
  } catch (error) {
    console.error('Waiting photo not discarded:', error)
    return false
  }
}

/** The photo is at the KP. An entry that stays is sent again when the form opens next, and the
 *  server knows it by its id. */
async function forgetPhoto(id: string): Promise<void> {
  try {
    await transact('readwrite', store => store.delete(id))
  } catch (error) {
    console.error('Waiting photo not removed:', error)
  }
}

/** Discarded since it was kept, here or in another tab. A device that cannot be read does not
 *  hold the photo back. */
async function isDiscarded(id: string): Promise<boolean> {
  if (silent) return false
  try {
    const stored = await transact<StoredPhoto | DiscardedPhoto | undefined>('readonly', store => store.get(id))
    return stored !== undefined && 'discarded' in stored
  } catch (error) {
    console.error('Waiting photo not readable:', error)
    return false
  }
}

/** The uploads of this page that are on their way: a form that opened again joins the closed one's. */
const uploads = new Map<string, Promise<string | null>>()

/**
 * Send a photo unless this page is sending it already – then that answer counts here too. Another tab's upload of the same photo is waited for. Resolves with the server's
 * filename, or with null when a `kept` photo was discarded: nothing is sent.
 */
export function sendOnce(id: string, send: () => Promise<string>, kept: boolean): Promise<string | null> {
  const known = uploads.get(id)
  if (known) return known
  const upload = afterOtherTabs(id, async () => (kept && (await isDiscarded(id)) ? null : send())).then(
    filename => {
      if (filename !== null) void forgetPhoto(id)
      return filename
    },
  ).finally(() => uploads.delete(id))
  uploads.set(id, upload)
  return upload
}

async function afterOtherTabs<T>(id: string, send: () => Promise<T>): Promise<T> {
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
