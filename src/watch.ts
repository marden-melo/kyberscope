import { errorMonitor } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import tls, { type ConnectionOptions, type SecureContext, type TLSSocket } from 'node:tls'
import { explain } from './explain.ts'
import type { Outcome } from './report.ts'
import { readSettings, settingsKey, type Settings } from './settings.ts'

// The types only know event names that are text.
const ERROR_MONITOR = errorMonitor as unknown as 'error'

export type Listener = (host: string, port: number | null, outcome: Outcome) => void

/**
 * Watches the client connections made through `tls.connect`, which is what `https`, `http2`,
 * `fetch` and most libraries use. It only listens: the arguments, the result and the errors of
 * `tls` are passed along untouched, and a mistake in here never reaches the app.
 *
 * Returns a function that reports at once what is still waiting to be explained.
 */
export function watchTls(listener: Listener): () => void {
  const { connect, createSecureContext } = tls
  const contexts = new WeakMap<SecureContext, Settings>()
  const explained = new Map<string, Outcome>()
  /** What was already reported, so that a busy app costs one lookup per connection. */
  const reported = new Set<string>()
  const waiting: (() => void)[] = []

  function flush() {
    for (const action of waiting.splice(0)) quietly(action)
  }

  /** Reports it after the event is over, because finding the cause there is not safe. */
  function report({ host, port }: Target, key: string, getOutcome: () => Outcome) {
    const id = JSON.stringify([host, port, key])
    if (reported.has(id)) return
    reported.add(id)
    if (!waiting.length) setImmediate(flush).unref()
    waiting.push(() => {
      let outcome = explained.get(key)
      if (!outcome) explained.set(key, (outcome = getOutcome()))
      listener(host, port, outcome)
    })
  }

  function connected(socket: TLSSocket, target: Target, settings?: Settings) {
    const protocol = socket.getProtocol()
    // Classic Diffie-Hellman has a type but no name.
    const info = socket.getEphemeralKeyInfo() as { name?: string; type?: string } | null
    const group = info?.name ?? info?.type ?? null
    const key = JSON.stringify([protocol, group, settings && settingsKey(settings)])
    report(target, key, () => explain({ protocol, group }, settings))
  }

  function watch(socket: TLSSocket, target: Target, settings?: Settings) {
    const onConnected = () => {
      stop()
      quietly(() => connected(socket, target, settings))
    }
    const onError = (error: NodeJS.ErrnoException) => {
      stop()
      quietly(() => failed(error?.code))
    }
    const onClose = () => {
      stop()
      quietly(() => failed())
    }
    const failed = (code?: unknown) => {
      const known = typeof code === 'string' && /^\w+$/.test(code)
      const reason = `no TLS connection was made (${known ? code : 'closed early'})`
      const nothing = { protocol: null, group: null } as const
      report(target, reason, () => ({
        status: 'unknown',
        cause: 'no-connection',
        ...nothing,
        reason,
      }))
    }
    const stop = () => {
      socket.off('secureConnect', onConnected)
      socket.off(ERROR_MONITOR, onError)
      socket.off('close', onClose)
    }
    socket.prependListener('secureConnect', onConnected)
    // Unlike an `error` listener, this one does not count as handling the error.
    socket.on(ERROR_MONITOR, onError)
    socket.on('close', onClose)
  }

  tls.createSecureContext = like(createSecureContext, function (this: unknown, ...args) {
    const context = Reflect.apply(createSecureContext, this, args)
    quietly(() => contexts.set(context, readSettings(args[0])))
    return context
  })

  tls.connect = like(connect, function (this: unknown, ...args: unknown[]) {
    const socket = Reflect.apply(connect, this, args) as TLSSocket
    quietly(() => {
      const options = readArguments(args)
      const { secureContext } = options
      const settings = secureContext ? contexts.get(secureContext) : readSettings(options)
      watch(socket, readTarget(options), settings)
    })
    return socket
  } as typeof connect)

  // Makes `import { connect } from 'node:tls'` see it too.
  syncBuiltinESMExports()
  return flush
}

interface Target {
  host: string
  port: number | null
}

/** Reads the arguments the way `tls.connect` does: options, port and host, or a path. */
function readArguments(args: unknown[]): ConnectionOptions {
  const [first, second, third] = args
  const extra = [second, third].find((item) => typeof item === 'object' && item !== null)
  if (typeof first === 'object' && first !== null) return { ...first, ...extra }
  if (typeof first === 'string' && !/^\d+$/.test(first.trim())) return { path: first, ...extra }
  const host = typeof second === 'string' ? second : undefined
  return { port: Number(first), ...(host && { host }), ...extra }
}

function readTarget({ host, port, path, servername, socket }: ConnectionOptions): Target {
  if (path && !socket) return { host: 'local socket', port: null }
  // An app that looked the address up itself still says the name here.
  const name = host && !net.isIP(host) ? host : servername || host
  const fallback = socket ? 'unknown host' : 'localhost'
  const remote = socket instanceof net.Socket ? socket.remotePort : undefined
  return {
    host: String(name || fallback)
      .toLowerCase()
      .replace(/[\p{C}\s]/gu, ''),
    port: Number(port ?? remote) || null,
  }
}

/** Gives a wrapper the name and length of the function it stands for. */
function like<T extends (...args: never[]) => unknown>(original: T, wrapper: T): T {
  for (const property of ['name', 'length'] as const) {
    Object.defineProperty(wrapper, property, { value: original[property], configurable: true })
  }
  return wrapper
}

export function quietly(action: () => void): void {
  try {
    action()
  } catch {
    // The app matters more than the report.
  }
}
