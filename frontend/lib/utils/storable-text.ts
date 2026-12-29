/**
 * JSON data as the server stores it: without the zero bytes and half emojis (lone surrogates) that
 * the backend drops from written texts (`backend/app/storable_body.py`). For a draft from this
 * device before it is compared with the server's version – else its own text, sent before, looks
 * like somebody else's. Half emojis go first: without the zero byte between them, two would join.
 */
export function storable<T>(value: T): T {
  const cleaned: unknown = JSON.parse(JSON.stringify(value), (_key, inner: unknown) =>
    typeof inner === 'string' ? inner.replace(/\p{Surrogate}/gu, '').replaceAll('\0', '') : inner,
  )
  return cleaned as T
}
