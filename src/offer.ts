import { constants } from 'node:crypto'
import { Duplex } from 'node:stream'
import tls, { type SecureContextOptions } from 'node:tls'
import { MAIN_GROUP, POST_QUANTUM_GROUPS } from './groups.ts'
import type { Settings } from './settings.ts'

// Taken before anything is wrapped, so that kyberscope never watches itself.
const { connect, createSecureContext } = tls

/** Settings that take nothing away from what this Node.js offers. */
const CLEAN = {
  ecdhCurve: 'auto',
  minVersion: 'TLSv1',
  maxVersion: 'TLSv1.3',
  ciphers: constants.defaultCoreCipherList,
} as const

/** The post-quantum groups that a client with these settings offers. */
export function offeredBy({ given, defaults }: Settings): string[] | undefined {
  return postQuantumOffer({ ...defaults, ...given } as SecureContextOptions)
}

/** What a client offers when this is the only setting that is not the usual one. */
export function offeredWithOnly(setting: Settings['given']): string[] | undefined {
  return postQuantumOffer({ ...CLEAN, ...setting } as SecureContextOptions)
}

/** Whether this Node.js can use the group at all, even if it does not offer it by default. */
export function isSupported(): boolean {
  if (offeredWithOnly({})?.includes(MAIN_GROUP)) return true
  // OpenSSL has it since 3.5. Asking an older one would leave an error behind in its queue.
  const [major = 0, minor = 0] = process.versions.openssl.split('.').map(Number)
  if (major > 0 && (major < 3 || (major === 3 && minor < 5))) return false
  return offeredWithOnly({ ecdhCurve: MAIN_GROUP })?.includes(MAIN_GROUP) ?? false
}

/**
 * Starts a handshake against nothing, in memory, to read the first message that a client with
 * these settings would send. No connection is opened. Undefined when there is no such message.
 *
 * Never call it from an event of a TLS socket. Node.js emits some of them from inside OpenSSL,
 * which would take an error from this handshake as one of the connection of the app.
 */
function postQuantumOffer(options: SecureContextOptions): string[] | undefined {
  const { minVersion, maxVersion, ...rest } = options
  const chunks: Buffer[] = []
  try {
    const secureContext = createSecureContext({
      ...rest,
      // Node.js refuses both at once.
      ...(!options.secureProtocol && { minVersion, maxVersion }),
      // Skips loading the certificate authorities, which are not needed here.
      ca: [],
    })
    const nowhere = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk)
        done()
      },
    })
    const socket = connect({ socket: nowhere, secureContext })
    socket.on('error', () => {})
    socket.destroy()
  } catch {
    return undefined
  }
  return readClientHello(Buffer.concat(chunks))
}

/** Reads the post-quantum groups in a ClientHello. TLS 1.2 cannot use them, so it has none. */
export function readClientHello(record: Buffer): string[] | undefined {
  const HANDSHAKE = 22
  const CLIENT_HELLO = 1
  const SUPPORTED_GROUPS = 10
  const SUPPORTED_VERSIONS = 43
  try {
    if (record[0] !== HANDSHAKE || record[5] !== CLIENT_HELLO) return undefined
    // The record and message headers, the version and the random bytes.
    let at = 5 + 4 + 2 + 32
    at += 1 + record.readUInt8(at) // session id
    at += 2 + record.readUInt16BE(at) // cipher suites
    at += 1 + record.readUInt8(at) // compression methods
    const end = at + 2 + record.readUInt16BE(at)
    at += 2
    let groups: number[] = []
    let versions: number[] = []
    while (at < end) {
      const type = record.readUInt16BE(at)
      const length = record.readUInt16BE(at + 2)
      const body = record.subarray(at + 4, at + 4 + length)
      if (type === SUPPORTED_GROUPS) groups = readNumbers(body.subarray(2))
      if (type === SUPPORTED_VERSIONS) versions = readNumbers(body.subarray(1))
      at += 4 + length
    }
    if (!versions.includes(0x0304)) return []
    return groups.flatMap((id) => POST_QUANTUM_GROUPS.get(id) ?? [])
  } catch {
    return undefined
  }
}

function readNumbers(bytes: Buffer): number[] {
  return Array.from({ length: bytes.length / 2 }, (_, index) => bytes.readUInt16BE(index * 2))
}
