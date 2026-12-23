import tls, { type SecureContextOptions } from 'node:tls'

/** The TLS settings that decide which key exchanges the app offers. Nothing else is read. */
export interface Settings {
  /** What the app passed to `tls`. */
  given: Partial<Values>
  /** The defaults of the process at that moment. A flag or the app may have changed them. */
  defaults: Pick<Values, 'ecdhCurve' | 'minVersion' | 'maxVersion' | 'ciphers'>
}

interface Values {
  ecdhCurve: string
  minVersion: string
  maxVersion: string
  ciphers: string
  secureProtocol: string
  secureOptions: number
}

const NAMES = [
  'ecdhCurve',
  'minVersion',
  'maxVersion',
  'ciphers',
  'secureProtocol',
  'secureOptions',
] as const

export function readSettings(options: SecureContextOptions = {}): Settings {
  const given: Record<string, unknown> = {}
  for (const name of NAMES) {
    const value = options[name]
    if (value !== undefined && value !== null && value !== '') given[name] = value
  }
  return {
    given,
    defaults: {
      ecdhCurve: tls.DEFAULT_ECDH_CURVE,
      minVersion: tls.DEFAULT_MIN_VERSION,
      maxVersion: tls.DEFAULT_MAX_VERSION,
      ciphers: tls.DEFAULT_CIPHERS,
    },
  }
}

/** The same settings always give the same key, so each combination is studied once. */
export function settingsKey({ given, defaults }: Settings): string {
  return JSON.stringify([
    NAMES.map((name) => given[name]),
    defaults.ecdhCurve,
    defaults.minVersion,
    defaults.maxVersion,
    defaults.ciphers,
  ])
}
