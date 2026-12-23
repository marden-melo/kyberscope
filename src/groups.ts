/**
 * The TLS groups that include ML-KEM, by code point.
 * https://www.iana.org/assignments/tls-parameters/tls-parameters.xhtml#tls-parameters-8
 */
export const POST_QUANTUM_GROUPS: ReadonlyMap<number, string> = new Map([
  [0x0200, 'MLKEM512'],
  [0x0201, 'MLKEM768'],
  [0x0202, 'MLKEM1024'],
  [0x11eb, 'SecP256r1MLKEM768'],
  [0x11ec, 'X25519MLKEM768'],
  [0x11ed, 'SecP384r1MLKEM1024'],
  [0x11ee, 'curveSM2MLKEM768'],
])

/** The group that OpenSSL offers first by default since 3.5. */
export const MAIN_GROUP = 'X25519MLKEM768'

export const isPostQuantum = (name: string) => /mlkem/i.test(name)
