/**
 * Whether a read has failed and nothing has answered since. `query.isError` alone forgets the
 * failure of a first read the moment the next try starts, and its `RetryNotice` would go away
 * under the finger.
 */
export function failedRead(query: { isError: boolean; data: unknown; errorUpdateCount: number }): boolean {
  return query.isError || (query.data === undefined && query.errorUpdateCount > 0)
}
