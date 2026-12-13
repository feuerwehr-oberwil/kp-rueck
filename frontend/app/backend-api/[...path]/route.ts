/**
 * API Route to proxy requests to the backend.
 * Using API routes instead of middleware for more reliable cookie handling.
 */
import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'
import { PROXY_TIMEOUT_MS, ProxyRequestError, readProxyBody } from '@/lib/proxy-body'

// Force Node.js runtime for reliable cookie handling
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Verbose request tracing is opt-in via DEBUG_API_PROXY=1 so production logs stay
// quiet and never echo cookie/token values. Errors are always logged.
const PROXY_DEBUG = process.env.DEBUG_API_PROXY === '1'
const debug = (...args: unknown[]) => {
  // eslint-disable-next-line no-console -- opt-in diagnostic tracing only
  if (PROXY_DEBUG) console.log(...args)
}

async function proxyRequest(request: NextRequest) {
  const backendUrl = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL

  if (!backendUrl) {
    console.error('[API Proxy] API_URL not configured!')
    return NextResponse.json({ error: 'Backend URL not configured' }, { status: 500 })
  }

  // Log backend URL once per request (helps debug connectivity)
  debug(`[API Proxy] Backend URL: ${backendUrl}`)

  // Get the path after /backend-api/
  const url = new URL(request.url)
  // Forward the path as received, trailing slash and all. We used to append a trailing slash
  // here, on the theory that FastAPI wants one — but only 76 of the backend's 346 routes are
  // declared with a slash. For the other 270 the append bought a guaranteed 307 plus a second
  // request for every single call, which the redirect-following below then silently absorbed:
  // the edge logs for the demo backend showed exactly 48x 307 and 48x 200 for 48 status polls.
  // Next no longer strips the slash (`skipTrailingSlashRedirect` in next.config.mjs), so the
  // client's `/api/personnel/` reaches the backend as written; a path a caller writes wrong
  // still redirects once and is picked up by the loop below.
  const targetPath = url.pathname.replace('/backend-api', '')
  const targetUrl = `${backendUrl}${targetPath}${url.search}`

  // Build headers
  const headers = new Headers()

  // Preserve every cookie, including SSO browser proof alongside existing sessions.
  const cookieHeader = request.headers.get('cookie')
    ?? (await cookies()).getAll().map(({ name, value }) => `${name}=${value}`).join('; ')
  if (cookieHeader) {
    headers.set('Cookie', cookieHeader)
  } else {
    debug(`[API Proxy] WARNING: No cookies found for ${targetPath}`)
  }

  // Forward other headers (excluding problematic ones)
  // Skip content-length: fetch auto-sets it from the body (Blob)
  //
  // X-Forwarded-For is relayed UNCHANGED (it is not in this list). The backend keys its login
  // throttle, Feld-Code lockout, request rate limit and the audit log's IP on the entry its
  // outermost proxy appended – the trusted_proxy_count-th from the RIGHT
  // (middleware/rate_limit.client_ip). By the time a request reaches this route, Caddy or
  // Railway's edge has already appended the real client address on the right, so forwarding
  // the header as received keeps that entry where the backend looks; whatever a client forged
  // sits further left and is ignored. Dropping the header (as this route once did) made the
  // backend fall back to the socket – this container – and every caller shared one address.
  // Appending our own hop would push the real entry one place left, so we don't.
  // The other x-forwarded-* and x-real-ip are still dropped: the backend reads none of them
  // and a client could set them freely.
  //
  // That is enough where this route reaches the backend without another proxy (compose:
  // API_URL=http://backend:8000). On Railway API_URL is the backend's PUBLIC domain, whose
  // edge appends THIS container's address – the same for every caller. So, with
  // CLIENT_ADDRESS_SECRET set on both services, the caller's address goes along in
  // X-KP-Client-Address, which the backend believes only with the secret
  // (middleware/rate_limit.client_ip_and_source). A client's own copies of those two headers
  // are always dropped.
  //
  // The caller's address is X-Real-IP, which Railway's edge sets to the client and overwrites
  // on every request. NOT the rightmost X-Forwarded-For entry: Railway's edge rewrites that
  // header to «<client>, <edge node>», so its last entry is one of Railway's own machines
  // (measured on staging 2026-11-15). Without X-Real-IP the rightmost entry is the fallback.
  const skipHeaders = [
    'host',
    'cookie',
    'connection',
    'content-length',
    'transfer-encoding',
    'keep-alive',
    'te',
    'trailer',
    'upgrade',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'x-kp-client-address',
    'x-kp-client-address-secret',
  ]
  request.headers.forEach((value, key) => {
    if (!skipHeaders.includes(key.toLowerCase())) {
      headers.set(key, value)
    }
  })

  const secret = process.env.CLIENT_ADDRESS_SECRET
  const caller =
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',').map(hop => hop.trim()).filter(Boolean).at(-1)
  if (secret && caller) {
    headers.set('X-KP-Client-Address', caller)
    headers.set('X-KP-Client-Address-Secret', secret)
  }

  const controller = new AbortController()
  const abort = () => controller.abort(request.signal.reason)
  request.signal.addEventListener('abort', abort, { once: true })
  if (request.signal.aborted) abort()
  const timeout = setTimeout(() => {
    controller.abort(new DOMException('Proxy timed out', 'TimeoutError'))
    request.signal.removeEventListener('abort', abort)
  }, PROXY_TIMEOUT_MS)
  const cleanup = () => {
    clearTimeout(timeout)
    request.signal.removeEventListener('abort', abort)
  }
  let releaseBody = () => {}
  let streaming = false

  try {
    const buffered = await readProxyBody(request, controller.signal)
    releaseBody = buffered.release
    const body = buffered.body

    // Follow redirects manually to preserve method, cookies, and enforce HTTPS
    let response = await fetch(targetUrl, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      signal: controller.signal,
    })

    // Follow up to 3 redirects (handles FastAPI trailing-slash + HTTP→HTTPS chains)
    let redirectCount = 0
    while ([301, 302, 307, 308].includes(response.status) && redirectCount < 3) {
      let location = response.headers.get('location')
      if (!location) break
      // Match the redirect to the scheme we actually reached the backend with. Railway's
      // edge terminates TLS, so its backend emits http:// Location headers for a request
      // that arrived over https — but forcing https unconditionally breaks a self-hosted
      // stack, where the backend is plain HTTP on the compose network and the upgraded URL
      // means a TLS handshake against a cleartext port (ERR_SSL_WRONG_VERSION_NUMBER).
      // FastAPI's trailing-slash redirect makes this the common path, not an edge case.
      if (targetUrl.startsWith('https://')) {
        location = location.replace(/^http:\/\//, 'https://')
      }
      // Never forward credentials/body to a different origin through a redirect.
      const redirectUrl = new URL(location, targetUrl)
      if (redirectUrl.origin !== new URL(targetUrl).origin) {
        await response.body?.cancel()
        throw new ProxyRequestError(502, 'Invalid backend redirect')
      }
      await response.body?.cancel()
      debug(`[API Proxy] Following ${response.status} redirect`)
      response = await fetch(redirectUrl, {
        method: request.method,
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
      })
      redirectCount++
    }

    // Debug: Log backend response status (presence of a cookie header only — never its value)
    if (response.status === 401) {
      debug(`[API Proxy] Backend returned 401 for ${targetPath} - cookie header sent: ${headers.has('Cookie')}`)
    }

    // Build response headers
    const responseHeaders = new Headers()

    // Forward Set-Cookie headers (log count only — values contain session tokens)
    const responseCookies = response.headers.getSetCookie()
    if (responseCookies.length > 0) {
      debug(`[API Proxy] Set-Cookie from backend for ${targetPath}: ${responseCookies.length} cookie(s)`)
    }
    responseCookies.forEach(cookie => {
      responseHeaders.append('Set-Cookie', cookie)
    })

    // fetch decompresses upstream bodies. Their wire length no longer describes the
    // stream we return; let Next/Caddy frame it instead of truncating the decoded body.
    response.headers.forEach((value, key) => {
      const lowerKey = key.toLowerCase()
      if (!['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie'].includes(lowerKey)) {
        responseHeaders.set(key, value)
      }
    })

    // Prevent caching – except what the backend itself declared public and immutable (the
    // weather radar frames, one PNG per 5-minute slot). Overwriting that made the browser
    // re-download every frame on every step of the radar loop.
    responseHeaders.set('Cache-Control', proxiedCacheControl(response, responseCookies.length > 0))

    // Keep cancellation/deadline active while downloads stream to the caller.
    const reader = response.body?.getReader()
    const responseBody = reader ? new ReadableStream<Uint8Array>({
      async pull(stream) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            cleanup()
            stream.close()
          } else {
            stream.enqueue(value)
          }
        } catch (error) {
          cleanup()
          stream.error(error)
        }
      },
      async cancel(reason) {
        controller.abort(reason)
        cleanup()
        await reader.cancel(reason)
      },
    }) : null
    const result = new NextResponse(responseBody, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
    streaming = responseBody !== null
    return result
  } catch (error) {
    if (error instanceof ProxyRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    if (controller.signal.aborted) {
      const status = request.signal.aborted ? 499 : 504
      return NextResponse.json({ error: status === 499 ? 'Request cancelled' : 'Backend timed out' }, { status })
    }
    // Errors can contain a URL with a share token; do not log the exception object.
    console.error('[API Proxy] Backend request failed')
    return NextResponse.json({ error: 'Proxy failed' }, { status: 502 })
  } finally {
    releaseBody()
    if (!streaming) cleanup()
  }
}

/**
 * The Cache-Control the browser gets for a proxied response. `no-store` unless the backend
 * marked a successful, cookie-free response `public` AND `immutable` – content addressed by
 * its URL that can never change, so caching it is always correct.
 */
function proxiedCacheControl(response: Response, setsCookies: boolean): string {
  const upstream = response.headers.get('cache-control') ?? ''
  const directives = upstream.toLowerCase().split(',').map((d) => d.trim())
  if (response.status === 200 && !setsCookies && directives.includes('public') && directives.includes('immutable')) {
    return upstream
  }
  return 'no-store, no-cache, must-revalidate'
}

export async function GET(request: NextRequest) {
  return proxyRequest(request)
}

export async function POST(request: NextRequest) {
  return proxyRequest(request)
}

export async function PUT(request: NextRequest) {
  return proxyRequest(request)
}

export async function PATCH(request: NextRequest) {
  return proxyRequest(request)
}

export async function DELETE(request: NextRequest) {
  return proxyRequest(request)
}
