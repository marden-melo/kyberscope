import { constants } from 'node:crypto'
import { MAIN_GROUP, isPostQuantum } from './groups.ts'
import { isSupported, offeredBy, offeredWithOnly } from './offer.ts'
import type { Outcome } from './report.ts'
import type { Settings } from './settings.ts'

/** What the socket itself says after the handshake. */
export interface Negotiated {
  protocol: string | null
  /** Null when Node.js does not say, which is what Node.js 22 does for post-quantum groups. */
  group: string | null
}

export function explain({ protocol, group }: Negotiated, settings?: Settings): Outcome {
  const facts = { protocol, group: protocol === 'TLSv1.3' ? group : null }
  const offered = settings && offeredBy(settings)

  if (protocol === 'TLSv1.3' && group === null) {
    // Node.js 22 can name every group except the ones with ML-KEM. The app offered these.
    if (offered?.length && !maySkipKeyExchange(settings)) {
      const name = offered.length === 1 ? offered[0]! : `one of ${offered.join(', ')}`
      return { ...facts, group: name, status: 'protected', cause: null, reason: name }
    }
    const reason = 'this Node.js does not say which key exchange was used'
    return { ...facts, status: 'unknown', cause: 'unknown', reason }
  }
  if (protocol === 'TLSv1.3' && isPostQuantum(group!)) {
    return { ...facts, status: 'protected', cause: null, reason: group! }
  }

  if (offered?.length) {
    const chose = protocol === 'TLSv1.3' ? group : `${protocol}, which cannot use it`
    const first = protocol === 'TLSv1.3' ? classicFirst(settings!) : undefined
    const order = first ? ` after ${first} in ecdhCurve` : ''
    const reason = `the app offered ${offered.join(', ')}${order}, the server chose ${chose}`
    return { ...facts, status: 'not-yet', cause: 'server', reason }
  }
  if (!isSupported()) {
    const { node, openssl } = process.versions
    const reason = `Node.js ${node} with OpenSSL ${openssl} does not have ${MAIN_GROUP}`
    return { ...facts, status: 'not-yet', cause: 'runtime', reason }
  }
  const culprits = offered && settings ? findCulprits(settings) : []
  if (culprits.length) {
    const reason = `turned off by ${culprits.join(' and ')}`
    return { ...facts, status: 'switched-off', cause: 'setting', reason }
  }
  const used = facts.group ?? protocol
  return { ...facts, status: 'not-yet', cause: 'unknown', reason: `used ${used}, cause unknown` }
}

/** The group that the app put before the post-quantum ones. Some servers follow that order. */
function classicFirst({ given, defaults }: Settings): string | undefined {
  const curves = given.ecdhCurve ?? defaults.ecdhCurve
  const first = curves.split(/[:/]/)[0]!
  return curves === 'auto' || isPostQuantum(first) ? undefined : first
}

/** With this option a resumed session may reuse its old secret, and then nothing is exchanged. */
const maySkipKeyExchange = (settings?: Settings) =>
  Boolean((settings?.given.secureOptions ?? 0) & constants.SSL_OP_ALLOW_NO_DHE_KEX)

/**
 * Tries each setting on its own. One that removes the post-quantum groups with everything else
 * at its usual value is a cause, whatever the other settings do.
 */
function findCulprits({ given, defaults }: Settings): string[] {
  const removes = (setting: Settings['given']) => offeredWithOnly(setting)?.length === 0
  if (removes({})) {
    const source = openSslConfig()
    return source ? [`the OpenSSL configuration (${source})`] : []
  }

  const found: string[] = []
  for (const name of ['ecdhCurve', 'maxVersion', 'secureProtocol'] as const) {
    if (given[name] && removes({ [name]: given[name] })) found.push(`${name}: '${given[name]}'`)
  }
  for (const name of ['secureOptions', 'ciphers'] as const) {
    if (given[name] && removes({ [name]: given[name] })) found.push(`the ${name} option`)
  }
  if (!given.ecdhCurve && removes({ ecdhCurve: defaults.ecdhCurve })) {
    found.push(`tls.DEFAULT_ECDH_CURVE = '${defaults.ecdhCurve}'`)
  }
  if (!given.maxVersion && !given.secureProtocol && removes({ maxVersion: defaults.maxVersion })) {
    const flag = `--tls-max-v${defaults.maxVersion.slice('TLSv'.length)}`
    found.push(hasFlag(flag) ? flag : `tls.DEFAULT_MAX_VERSION = '${defaults.maxVersion}'`)
  }
  return found
}

/** Where the process was told to read an OpenSSL configuration from. The path is not reported. */
function openSslConfig(): string | undefined {
  if (hasFlag('--openssl-config')) return '--openssl-config'
  if (process.env['OPENSSL_CONF']) return 'OPENSSL_CONF'
  if (hasFlag('--openssl-shared-config')) return '--openssl-shared-config'
  return undefined
}

function hasFlag(flag: string): boolean {
  const flags = [...process.execArgv, ...(process.env['NODE_OPTIONS'] ?? '').split(/\s+/)]
  return flags.some((text) => text.split('=')[0] === flag)
}
