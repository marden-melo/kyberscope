import assert from 'node:assert/strict'
import { test } from 'node:test'
import { offeredWithOnly, readClientHello } from '../src/offer.ts'
import { hybrid } from './helpers.ts'

/** A ClientHello with only what matters here. */
function hello(groups: number[], versions = [0x0304]): Buffer {
  const u16 = (...values: number[]) =>
    Buffer.concat(values.map((value) => Buffer.from([value >> 8, value & 255])))
  const extension = (type: number, body: Buffer) => Buffer.concat([u16(type, body.length), body])
  const extensions = Buffer.concat([
    extension(0, Buffer.from('ignored')),
    extension(10, Buffer.concat([u16(groups.length * 2), u16(...groups)])),
    extension(43, Buffer.concat([Buffer.from([versions.length * 2]), u16(...versions)])),
  ])
  return Buffer.concat([
    Buffer.from([22, 3, 1, 0, 0, 1, 0, 0, 0, 3, 3]),
    Buffer.alloc(32),
    Buffer.from([0, 0, 2, 0x13, 0x01, 1, 0]),
    u16(extensions.length),
    extensions,
  ])
}

test('reads the post-quantum groups of a ClientHello', () => {
  assert.deepEqual(readClientHello(hello([0x11ec, 0x1d, 0x11ed])), [
    'X25519MLKEM768',
    'SecP384r1MLKEM1024',
  ])
  assert.deepEqual(readClientHello(hello([0x1d, 0x17])), [])
})

test('TLS 1.2 alone cannot use them', () => {
  assert.deepEqual(readClientHello(hello([0x11ec], [0x0303])), [])
})

test('anything else is not a ClientHello', () => {
  const alert = Buffer.from([21, 3, 3, 0, 2, 2, 40])
  const cut = hello([0x11ec]).subarray(0, 60)
  for (const bytes of [Buffer.alloc(0), alert, cut]) {
    assert.equal(readClientHello(bytes), undefined)
  }
})

test('sees what this Node.js would offer', hybrid, () => {
  assert.deepEqual(offeredWithOnly({}), ['X25519MLKEM768'])
  assert.deepEqual(offeredWithOnly({ ecdhCurve: 'X25519' }), [])
  assert.deepEqual(offeredWithOnly({ maxVersion: 'TLSv1.2' }), [])
  assert.equal(offeredWithOnly({ ecdhCurve: 'there-is-no-such-group' }), undefined)
})
