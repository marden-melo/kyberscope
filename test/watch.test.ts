import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { suite, test } from 'node:test'
import { app, execute, folder, hybrid, outcomeOf, serve, watch, watcher } from './helpers.ts'

const PROTECTED = {
  status: 'protected',
  cause: null,
  protocol: 'TLSv1.3',
  group: 'X25519MLKEM768',
  reason: 'X25519MLKEM768',
}

suite('every way to connect', { ...hybrid, concurrency: 2 }, () => {
  const ways: Record<string, (port: number) => string> = {
    fetch: (port) => `await (await fetch('https://localhost:${port}/')).text()`,
    'https.get': (port) => `
      import { get } from 'node:https'
      get('https://localhost:${port}/', { agent: false }, (response) => response.resume())`,
    'tls.connect with options': (port) => `
      import { connect } from 'node:tls'
      const socket = connect({ host: 'localhost', port: ${port} }, () => socket.destroy())`,
    'tls.connect with a port and a host': (port) => `
      import tls from 'node:tls'
      const socket = tls.connect(${port}, 'localhost', {}, () => socket.destroy())`,
    'tls.connect over an open socket': (port) => `
      import net from 'node:net'
      import tls from 'node:tls'
      const plain = net.connect(${port}, 'localhost', () => {
        const socket = tls.connect({ socket: plain, servername: 'localhost' }, () => socket.destroy())
      })`,
    'http2.connect': (port) => `
      import http2 from 'node:http2'
      const session = http2.connect('https://localhost:${port}')
      session.on('connect', () => session.close())`,
    'a CommonJS dependency that keeps its own copy of connect': (port) => `
      import { createRequire } from 'node:module'
      const { connect } = createRequire(import.meta.url ?? 'file:///')('node:tls')
      const socket = connect(${port}, 'localhost', () => socket.destroy())`,
  }
  for (const [name, code] of Object.entries(ways)) {
    test(name, async () => {
      const port = await serve()
      const { report } = await watch(code(port))
      assert.deepEqual(report.hosts, [
        { host: 'localhost', port, status: 'protected', outcomes: [PROTECTED] },
      ])
    })
  }

  test('a function that was kept before the app started', async () => {
    const port = await serve()
    const setup = join(folder, 'set up.cjs')
    writeFileSync(setup, "globalThis.kept = require('node:tls').connect")
    const code = `const socket = kept(${port}, 'localhost', () => socket.destroy())`
    const { report } = await watch(code, { flags: ['--require', setup] })
    assert.deepEqual(report.hosts, [
      { host: 'localhost', port, status: 'protected', outcomes: [PROTECTED] },
    ])
  })
})

suite('why a connection is not protected', { ...hybrid, concurrency: 2 }, () => {
  const connect = (port: number, options = '') => `
    import tls from 'node:tls'
    const socket = tls.connect({ host: 'localhost', port: ${port}, ${options} }, () => socket.destroy())
    socket.on('error', () => {})`

  test('the server chose another group', async () => {
    const outcome = await outcomeOf(connect(await serve({ ecdhCurve: 'X25519:P-256' })))
    assert.equal(outcome.status, 'not-yet')
    assert.equal(outcome.cause, 'server')
    assert.equal(outcome.group, 'X25519')
    assert.equal(outcome.reason, 'the app offered X25519MLKEM768, the server chose X25519')
  })

  test('the server chose a group that Node.js does not name', async () => {
    const outcome = await outcomeOf(connect(await serve({ ecdhCurve: 'ffdhe2048' })))
    assert.equal(outcome.status, 'not-yet')
    assert.equal(outcome.cause, 'server')
    assert.equal(outcome.group, 'DH')
  })

  test('the server only has TLS 1.2', async () => {
    const outcome = await outcomeOf(connect(await serve({ maxVersion: 'TLSv1.2' })))
    assert.equal(outcome.cause, 'server')
    assert.equal(outcome.protocol, 'TLSv1.2')
    assert.match(outcome.reason, /the server chose TLSv1\.2, which cannot use it$/)
  })

  const settings: [name: string, options: string, reason: string][] = [
    ['ecdhCurve', "ecdhCurve: 'prime256v1'", "turned off by ecdhCurve: 'prime256v1'"],
    ['maxVersion', "maxVersion: 'TLSv1.2'", "turned off by maxVersion: 'TLSv1.2'"],
    [
      'secureProtocol',
      "secureProtocol: 'TLSv1_2_method'",
      "turned off by secureProtocol: 'TLSv1_2_method'",
    ],
    [
      'two settings at once',
      "ecdhCurve: 'prime256v1', maxVersion: 'TLSv1.2'",
      "turned off by ecdhCurve: 'prime256v1' and maxVersion: 'TLSv1.2'",
    ],
    [
      'a context made in advance',
      "secureContext: tls.createSecureContext({ ecdhCurve: 'X25519' })",
      "turned off by ecdhCurve: 'X25519'",
    ],
  ]
  for (const [name, options, reason] of settings) {
    test(name, async () => {
      const outcome = await outcomeOf(connect(await serve(), options))
      assert.equal(outcome.status, 'switched-off')
      assert.equal(outcome.cause, 'setting')
      assert.equal(outcome.reason, reason)
    })
  }

  test('the app is to blame even if the server would refuse too', async () => {
    const port = await serve({ ecdhCurve: 'X25519' })
    const outcome = await outcomeOf(connect(port, "ecdhCurve: 'X25519'"))
    assert.equal(outcome.cause, 'setting')
  })

  test('a default changed by the app', async () => {
    const change = "tls.DEFAULT_ECDH_CURVE = 'X25519'"
    const code = connect(await serve()).replace('const socket', `${change}; $&`)
    const outcome = await outcomeOf(code)
    assert.equal(outcome.reason, "turned off by tls.DEFAULT_ECDH_CURVE = 'X25519'")
  })

  test('a flag, also when it is in NODE_OPTIONS', async () => {
    const code = connect(await serve())
    const flag = '--tls-max-v1.2'
    const reason = `turned off by ${flag}`
    assert.equal((await outcomeOf(code, { flags: [flag] })).reason, reason)
    assert.equal((await outcomeOf(code, { env: { NODE_OPTIONS: flag } })).reason, reason)
  })

  test('an OpenSSL configuration', async () => {
    const file = join(folder, 'openssl.cnf')
    const section = '[a]\nssl_conf = b\n[b]\nsystem_default = c\n[c]\nGroups = X25519:P-256\n'
    writeFileSync(file, `nodejs_conf = a\n${section}`)
    const code = connect(await serve())
    const outcome = await outcomeOf(code, { flags: [`--openssl-config=${file}`] })
    assert.equal(outcome.reason, 'turned off by the OpenSSL configuration (--openssl-config)')
    assert.doesNotMatch(JSON.stringify(outcome), /openssl\.cnf/)
  })

  test('a list of old ciphers does not turn it off', async () => {
    const flags = ['--tls-cipher-list=ECDHE-ECDSA-AES128-GCM-SHA256']
    assert.deepEqual(await outcomeOf(connect(await serve()), { flags }), PROTECTED)
  })
})

test(
  'an old Node.js is the cause when it has no post-quantum groups',
  { skip: hybrid.skip ? false : 'this Node.js has them' },
  async () => {
    const code = `await (await fetch('https://localhost:${await serve()}/')).text()`
    const outcome = await outcomeOf(code)
    assert.equal(outcome.status, 'not-yet')
    assert.equal(outcome.cause, 'runtime')
    assert.match(outcome.reason, /^Node\.js [\d.]+ with OpenSSL \S+ does not have X25519MLKEM768$/)
  },
)

test('other groups with ML-KEM count too', hybrid, async () => {
  const groups = 'SecP384r1MLKEM1024:X25519MLKEM768'
  const port = await serve({ ecdhCurve: groups })
  const outcome = await outcomeOf(`
    import tls from 'node:tls'
    const options = { host: 'localhost', port: ${port}, ecdhCurve: '${groups}' }
    const socket = tls.connect(options, () => socket.destroy())`)
  assert.equal(outcome.status, 'protected')
  assert.match(outcome.reason, /SecP384r1MLKEM1024/)
})

test('says when the app put a classic group first', hybrid, async () => {
  const port = await serve({ ecdhCurve: 'X25519MLKEM768:X25519' })
  const outcome = await outcomeOf(`
    import tls from 'node:tls'
    const options = { host: 'localhost', port: ${port}, ecdhCurve: 'X25519:X25519MLKEM768' }
    const socket = tls.connect(options, () => socket.destroy())`)
  assert.equal(outcome.status, 'not-yet')
  assert.equal(
    outcome.reason,
    'the app offered X25519MLKEM768 after X25519 in ecdhCurve, the server chose X25519',
  )
})

suite('the life of a connection', { ...hybrid, concurrency: 2 }, () => {
  test('keep-alive', async () => {
    const { report } = await watch(`
      import https from 'node:https'
      const agent = new https.Agent({ keepAlive: true, maxSockets: 1 })
      for (let i = 0; i < 3; i++) await new Promise((resolve) =>
        https.get('https://localhost:${await serve()}/', { agent }, (r) => r.resume().on('end', resolve)))
      agent.destroy()`)
    assert.deepEqual(
      report.hosts.map((host) => host.outcomes),
      [[PROTECTED]],
    )
  })

  for (const [version, status] of [
    ['TLSv1.3', 'protected'],
    ['TLSv1.2', 'not-yet'],
  ] as const) {
    test(`a resumed ${version} session`, async () => {
      const port = await serve({ maxVersion: version })
      const { report, stderr } = await watch(`
        import tls from 'node:tls'
        import { once } from 'node:events'
        let session
        for (let i = 0; i < 2; i++) {
          const socket = tls.connect({ host: 'localhost', port: ${port}, session })
          socket.on('session', (value) => (session = value))
          await once(socket, 'secureConnect')
          console.log('reused', socket.isSessionReused())
          socket.write('GET / HTTP/1.1\\r\\nhost: localhost\\r\\nconnection: close\\r\\n\\r\\n')
          socket.resume()
          await once(socket, 'close')
        }`)
      assert.match(stderr, /reused false\nreused true/)
      assert.equal(report.hosts[0]!.status, status)
      assert.equal(report.hosts[0]!.outcomes.length, 1)
    })
  }

  test('a handshake that fails', async () => {
    const server = createServer((socket) => socket.destroy()).listen(0)
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    const { report, stderr } = await watch(
      `await fetch('https://localhost:${port}/').catch((error) => console.log(error.cause.code))`,
    )
    server.close()
    const [host] = report.hosts
    assert.equal(host!.status, 'unknown')
    assert.equal(host!.outcomes[0]!.cause, 'no-connection')
    assert.ok(host!.outcomes[0]!.reason.includes(stderr.trim()), stderr)
  })

  test('a certificate that the app does not trust', async () => {
    const code = `await fetch('https://localhost:${await serve()}/').catch(() => {})`
    const outcome = await outcomeOf(code, { env: { NODE_EXTRA_CA_CERTS: '' } })
    assert.equal(outcome.reason, 'no TLS connection was made (DEPTH_ZERO_SELF_SIGNED_CERT)')
  })

  test('worker threads', async () => {
    const [first, second] = [await serve(), await serve({ ecdhCurve: 'X25519' })]
    const inWorker = `fetch('https://localhost:${second}/').then((r) => r.text())`
    const { report } = await watch(`
      import { Worker } from 'node:worker_threads'
      await (await fetch('https://localhost:${first}/')).text()
      new Worker(${JSON.stringify(inWorker)}, { eval: true })`)
    const statuses = Object.fromEntries(report.hosts.map((host) => [host.port, host.status]))
    assert.deepEqual(statuses, { [first]: 'protected', [second]: 'not-yet' })
  })

  test('an app that crashes', async () => {
    const { report, stderr, code } = await watch(`
      await (await fetch('https://localhost:${await serve()}/')).text()
      throw new Error('boom')`)
    assert.equal(code, 1)
    assert.match(stderr, /Error: boom/)
    assert.equal(report.hosts[0]!.status, 'protected')
  })

  test('an app that is killed', async () => {
    const { report, code } = await watch(`
      await (await fetch('https://localhost:${await serve()}/')).text()
      process.kill(process.pid, 'SIGKILL')`)
    assert.notEqual(code, 0)
    assert.equal(report.hosts[0]!.status, 'protected')
  })
})

suite('the app does not notice', { concurrency: 2 }, () => {
  /** Runs the code with and without kyberscope. It must print and end the same way. */
  async function same(code: string) {
    const [without, withIt] = await Promise.all([
      execute(process.execPath, app(code)),
      execute(process.execPath, app(code, ['--import', watcher])),
    ])
    assert.equal(withIt.stdout, without.stdout)
    assert.deepEqual([withIt.code, withIt.signal], [without.code, without.signal])
    return withIt
  }

  test('the functions, the socket and its listeners look the same', async () => {
    const { stdout } = await same(`
      import tls from 'node:tls'
      console.log(tls.connect.name, tls.connect.length, tls.createSecureContext.length)
      const options = Object.freeze({ host: 'localhost', port: ${await serve()} })
      const socket = tls.connect(options, function () {
        const events = socket.eventNames().map((name) => [String(name), socket.listenerCount(name)])
        console.log(this === socket, JSON.stringify(events.sort()), socket.getCipher().name)
        socket.destroy()
      })`)
    assert.match(stdout, /^connect \d \d\ntrue \[/)
  })

  test('wrong arguments throw the same error', async () => {
    await same(`
      import tls from 'node:tls'
      for (const args of [[], [{ ecdhCurve: 'nope' }], [{ port: 99999 }], [443, 'localhost', { minVersion: 'x' }]]) {
        try { tls.connect(...args).on('error', (error) => console.log(error.code)) }
        catch (error) { console.log(error.code, error.message) }
      }`)
  })

  test('an error that nobody handles still ends the app', async () => {
    const { code, stderr } = await same(`
      import tls from 'node:tls'
      tls.connect({ host: 'localhost', port: 1 })`)
    assert.equal(code, 1)
    assert.match(stderr, /ECONNREFUSED/)
  })

  test('the report has only hosts, ports and TLS facts', async () => {
    const { stderr } = await same(`
      await (await fetch('https://localhost:${await serve()}/private-path?token=private-query', {
        method: 'POST', body: 'private-body', headers: { authorization: 'private-header' },
      })).text()`)
    assert.match(stderr, /localhost:\d+/)
    assert.doesNotMatch(stderr, /private/)
  })
})
