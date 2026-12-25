import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { StaticFiles } from '../apps/server/src/static-files.js'

test('the built client is served from memory, and nothing outside it can be reached', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'party-static-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  mkdirSync(join(folder, 'dist', 'assets'), { recursive: true })
  writeFileSync(join(folder, 'secret.txt'), 'secret')
  writeFileSync(join(folder, 'dist', 'index.html'), '<h1>Party</h1>')
  writeFileSync(join(folder, 'dist', 'assets', 'index-abc.js'), 'go()')

  const files = new StaticFiles(join(folder, 'dist'))
  const server = createServer((request, response) => {
    if (!files.serve(request, response, request.url ?? '/')) response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const page = await fetch(`${address}/`)
  assert.equal(await page.text(), '<h1>Party</h1>')
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(page.headers.get('cache-control'), 'no-cache')

  const script = await fetch(`${address}/assets/index-abc.js`)
  assert.equal(await script.text(), 'go()')
  assert.match(script.headers.get('content-type') ?? '', /^text\/javascript/)
  assert.match(script.headers.get('cache-control') ?? '', /immutable/)

  assert.equal((await fetch(`${address}/%2e%2e%2fsecret.txt`)).status, 404)
  assert.equal((await fetch(`${address}/`, { method: 'POST' })).status, 404)
})

test('without a build there is nothing to serve', () => {
  assert.equal(new StaticFiles(join(tmpdir(), 'party-no-such-folder')).size, 0)
})
