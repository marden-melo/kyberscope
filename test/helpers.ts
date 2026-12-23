import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createSecureServer, type SecureServerOptions } from 'node:http2'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { isSupported } from '../src/offer.ts'
import type { Report } from '../src/report.ts'
import { createCertificate } from './certificate.ts'

export const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
export const watcher = new URL('../src/index.ts', import.meta.url).href

/** Before 22.20 and 24.5, Node.js has no post-quantum groups, so most cases can't be tested. */
export const hybrid = { skip: isSupported() ? false : 'this Node.js has no post-quantum groups' }

export const folder = mkdtempSync(join(tmpdir(), 'kyberscope-test-'))
const { key, cert } = createCertificate()
const ca = join(folder, 'ca.pem')
writeFileSync(ca, cert)

const servers: { close(): void }[] = []
after(() => {
  for (const server of servers) server.close()
  rmSync(folder, { recursive: true, force: true })
})

/** Starts an HTTP/1 and HTTP/2 server on this computer and returns its port. */
export async function serve(options: SecureServerOptions = {}): Promise<number> {
  const server = createSecureServer({ key, cert, allowHTTP1: true, ...options }, (_, response) =>
    response.end('hello'),
  )
  server.on('sessionError', () => {}).on('tlsClientError', () => {})
  servers.push(server)
  await once(server.listen(0), 'listening')
  // The test process must be able to end while a client keeps its connection open.
  server.unref()
  return (server.address() as AddressInfo).port
}

export interface Options {
  flags?: string[]
  env?: Record<string, string>
}

/** Runs a program to its end and returns what it printed. */
export async function execute(program: string, args: string[], { env }: Options = {}) {
  const child = spawn(program, args, {
    env: {
      ...process.env,
      NODE_EXTRA_CA_CERTS: ca,
      NODE_OPTIONS: '',
      NODE_TEST_CONTEXT: undefined,
      NO_COLOR: '1',
      FORCE_COLOR: undefined,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    child.exitCode === null && child.signalCode === null && once(child, 'exit'),
  ])
  return { stdout, stderr, code: child.exitCode, signal: child.signalCode }
}

/** Arguments that make Node.js run this code as an app. */
export const app = (code: string, flags: string[] = []) => [
  ...flags,
  '--input-type=module',
  '--eval',
  code,
]

/** Runs the code under the command line and returns the report. */
export async function watch(code: string, { flags, ...options }: Options = {}) {
  const command = [cli, '--json', '--', process.execPath, ...app(code, flags)]
  const result = await execute(process.execPath, command, options)
  assert.match(result.stdout, /^\{/, result.stderr)
  return { ...result, report: JSON.parse(result.stdout) as Report }
}

/** Runs the code, which must connect to one host, and returns how it went. */
export async function outcomeOf(code: string, options?: Options) {
  const { report, stderr } = await watch(code, options)
  assert.equal(report.hosts.length, 1, stderr)
  const [host] = report.hosts
  assert.equal(host!.outcomes.length, 1, JSON.stringify(host))
  return host!.outcomes[0]!
}
