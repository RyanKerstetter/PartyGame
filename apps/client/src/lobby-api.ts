// The lobby server's HTTP API, as the page asks it things. The dev and preview servers forward /api to the lobby
// server, so the page only needs its own origin.
export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  // An empty or non-JSON body means the request never reached the lobby server (a dev server running without its
  // proxy, say), so the status is reported instead of a parse error.
  const text = await response.text()
  let result: ({ error?: string } & T) | undefined
  try {
    result = JSON.parse(text) as { error?: string } & T
  } catch {
    throw new Error(`The lobby server did not answer correctly (HTTP ${response.status}). Is it running? Try restarting npm run dev.`)
  }
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status})`)
  return result
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}
