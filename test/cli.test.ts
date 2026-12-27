import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite, test } from 'node:test'
import { explain } from '../src/explain.ts'
import { withPreload } from '../src/node-options.ts'
import { addOutcome, compareReports, emptyReport } from '../src/report.ts'
import type { HostReport, Report } from '../src/report.ts'
import { VERSION } from '../src/version.ts'
import { app, cli, execute, folder, hybrid, serve, watch, watcher } from './helpers.ts'

const windows = process.platform === 'win32'
const kyberscope = (...args: string[]) => execute(process.execPath, [cli, ...args])
const node = (code: string) => ['--', process.execPath, ...app(code)]
const get = (port: number, options = '') => `
  import https from 'node:https'
  https.get({ host: 'localhost', port: ${port}, agent: false, ${options} }, (response) => response.resume())
  console.log('from the app')`

suite('output', { concurrency: 2 }, () => {
  test('one line per host, on stderr, when the app ends', hybrid, async () => {
    const [first, second] = [await serve(), await serve({ ecdhCurve: 'X25519' })]
    const { stdout, stderr, code } = await kyberscope(
      ...node(`
        await fetch('https://localhost:${first}/')
        await fetch('https://localhost:${second}/')
        console.log('from the app')
        process.exit()`),
    )
    assert.equal(code, 0)
    assert.equal(stdout, 'from the app\n')
    assert.match(stderr, /^kyberscope {2}Node\.js [\d.]+, OpenSSL \S+$/m)
    assert.match(stderr, new RegExp(`^localhost:${first} {2}protected {5}X25519MLKEM768$`, 'm'))
    assert.match(stderr, new RegExp(`^localhost:${second} {2}not yet {7}the app offered`, 'm'))
    assert.match(stderr, /^1 of 2 hosts with a post-quantum key exchange\./m)
  })

  test('without the command line, with --import', hybrid, async () => {
    const port = await serve()
    const args = app(get(port), ['--import', watcher])
    const { stdout, stderr, code } = await execute(process.execPath, args)
    assert.equal(code, 0)
    assert.equal(stdout, 'from the app\n')
    assert.match(stderr, new RegExp(`^localhost:${port} {2}protected`, 'm'))
  })

  test('--json leaves only the report on stdout', async () => {
    const { report, stderr } = await watch(get(await serve()))
    assert.equal(stderr, 'from the app\n')
    assert.equal(report.format, 1)
    assert.deepEqual(report.runtimes, [
      { node: process.versions.node, openssl: process.versions.openssl },
    ])
  })

  test('an app without connections', async () => {
    const { stderr } = await kyberscope(...node(''))
    assert.match(stderr, /No outgoing TLS connections were seen\./)
  })

  test('the processes that the app starts', hybrid, async () => {
    const port = await serve()
    const { report } = await watch(`
      import { spawnSync } from 'node:child_process'
      const code = "fetch('https://localhost:${port}/').then((r) => r.text())"
      spawnSync(process.execPath, ['--eval', code], { stdio: 'inherit' })`)
    assert.deepEqual(
      report.hosts.map((host) => [host.port, host.status]),
      [[port, 'protected']],
    )
  })

  test('what ran without being watched is not called clean', hybrid, async () => {
    const port = await serve()
    const request = `fetch('https://localhost:${port}/').then((r) => r.text())`
    const { code, stderr } = await kyberscope(
      ...node(`
        import { spawnSync } from 'node:child_process'
        import { Worker } from 'node:worker_threads'
        const { KYBERSCOPE_DIR, NODE_OPTIONS, ...env } = process.env
        const code = ${JSON.stringify(request)}
        spawnSync(process.execPath, ['--eval', code], { stdio: 'inherit', env })
        new Worker(code, { eval: true, env })`),
    )
    assert.equal(code, 0)
    assert.match(stderr, /^No outgoing TLS connections were seen in what was watched\.$/m)
    assert.match(stderr, /^Not watched, so their connections are not here:$/m)
    assert.match(stderr, /^ {2}\(child process of node\) {2}the app started it with an env/m)
    assert.match(stderr, /^ {2}\(a worker thread\) {2}the app started it with an env/m)
  })

  test(
    'a script that replaces NODE_OPTIONS, called by another one',
    { skip: windows },
    async () => {
      const project = join(folder, 'project')
      mkdirSync(project)
      const scripts = { outer: 'npm run inner', inner: 'NODE_OPTIONS=--no-warnings node -p 6*7' }
      writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts }))
      const command = ['npm', '--prefix', project, 'run', '--silent', 'outer']
      const { stdout } = await kyberscope('--json', '--', ...command)
      assert.deepEqual((JSON.parse(stdout) as Report).unwatched, [
        { name: '(npm script inner)', reason: 'it replaces NODE_OPTIONS' },
      ])
    },
  )

  test('a process where it could not start', async () => {
    const { report } = await watch(`
      import { spawnSync } from 'node:child_process'
      spawnSync(process.execPath, ['--no-experimental-require-module', '--eval', ''])`)
    assert.equal(report.unwatched?.length, 1)
    assert.match(report.unwatched[0]!.reason, /^kyberscope could not start in it \(ERR_\w+\)$/)
  })

  test('on demand, from the app', hybrid, async () => {
    const port = await serve()
    const code = `
      import { getReport } from ${JSON.stringify(watcher)}
      await (await fetch('https://localhost:${port}/')).text()
      console.log(JSON.stringify(getReport().hosts.map((host) => host.status)))`
    const { stdout } = await execute(process.execPath, app(code))
    assert.equal(stdout, '["protected"]\n')
  })
})

suite('baseline', { ...hybrid, concurrency: 2 }, () => {
  const file = join(folder, 'baseline.json')

  test('fails only when a protected host no longer is', async () => {
    const port = await serve()
    const saved = await kyberscope('--save', file, ...node(get(port)))
    assert.equal(saved.code, 0)
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as Report).hosts[0]!.status, 'protected')

    const [same, lost, missing] = await Promise.all([
      kyberscope('--baseline', file, ...node(get(port))),
      kyberscope('--baseline', file, ...node(get(port, "ecdhCurve: 'P-256'"))),
      kyberscope('--baseline', file, ...node('')),
    ])
    assert.equal(same.code, 0)
    assert.match(same.stderr, /No host lost the protection/)
    assert.equal(lost.code, 1)
    assert.match(lost.stderr, /No longer protected:\n {2}localhost:\d+ {2}turned off by ecdhCurve/)
    assert.equal(missing.code, 0)
    assert.match(missing.stderr, /not checked in this run: localhost:\d+/)
  })

  test('--strict fails also for what was not checked or not watched', async () => {
    const strict = join(folder, 'strict.json')
    const port = await serve()
    await kyberscope('--save', strict, ...node(get(port)))
    const alone = `
      import { spawnSync } from 'node:child_process'
      spawnSync(process.execPath, ['--eval', ''], { env: {} })`
    const options = ['--strict', '--baseline', strict]
    const [same, missing, unwatched, lenient, failed] = await Promise.all([
      kyberscope(...options, ...node(get(port))),
      kyberscope(...options, ...node('')),
      kyberscope('--strict', ...node(alone)),
      kyberscope(...node(alone)),
      kyberscope(...options, ...node('process.exit(7)')),
    ])
    assert.equal(same.code, 0, same.stderr)
    assert.doesNotMatch(same.stderr, /--strict/)
    assert.equal(missing.code, 1)
    assert.match(missing.stderr, /--strict fails because .* not checked \(localhost:\d+\)\.$/m)
    assert.equal(unwatched.code, 1)
    assert.match(
      unwatched.stderr,
      /--strict fails because .* watched: \(child process of node\)\.$/m,
    )
    assert.equal(lenient.code, 0)
    assert.equal(failed.code, 7)
  })

  test('refuses a file that is not a report, before running anything', async () => {
    const wrong = join(folder, 'wrong.json')
    writeFileSync(wrong, '{}')
    for (const path of [wrong, join(folder, 'nothing.json')]) {
      const { code, stdout, stderr } = await kyberscope(
        `--baseline=${path}`,
        ...node('console.log("ran")'),
      )
      assert.equal(code, 2)
      assert.equal(stdout, '')
      assert.match(stderr, /Could not read the baseline/)
    }
  })

  test('new hosts and hosts that were never protected do not fail', async () => {
    const host = (name: string, status: HostReport['status']): HostReport => ({
      host: name,
      port: 443,
      status,
      outcomes: [],
    })
    const report = (...hosts: HostReport[]): Report => ({ format: 1, runtimes: [], hosts })
    const before = report(host('a', 'not-yet'), host('b', 'protected'), host('c', 'protected'))
    const now = report(host('a', 'switched-off'), host('b', 'unknown'), host('d', 'not-yet'))
    const { lost, unchecked } = compareReports(before, now)
    assert.deepEqual(lost, [])
    assert.deepEqual(
      unchecked.map((item) => item.host),
      ['b', 'c'],
    )
  })

  test('a connection that nobody could tell is worse than a protected one', () => {
    const report = emptyReport()
    addOutcome(report, 'a', 443, explain({ protocol: 'TLSv1.3', group: 'X25519MLKEM768' }))
    const before = structuredClone(report)
    const failed = { protocol: null, group: null, reason: 'closed early' }
    addOutcome(report, 'a', 443, { status: 'unknown', cause: 'no-connection', ...failed })
    assert.equal(report.hosts[0]!.status, 'protected')
    addOutcome(report, 'a', 443, explain({ protocol: 'TLSv1.3', group: null }))
    assert.equal(report.hosts[0]!.status, 'unknown')
    assert.equal(report.hosts[0]!.outcomes[0]!.cause, 'unknown')
    assert.equal(compareReports(before, report).unchecked.length, 1)
    addOutcome(report, 'a', 443, explain({ protocol: 'TLSv1.3', group: 'X25519' }))
    assert.equal(report.hosts[0]!.status, 'not-yet')
  })
})

suite('the command', { concurrency: 2 }, () => {
  test('its exit code is kept', async () => {
    assert.equal((await kyberscope(...node('process.exit(7)'))).code, 7)
  })

  test('its options are its own, with or without --', async () => {
    const code = 'console.log(process.argv.at(-1))'
    for (const dashes of [['--'], []]) {
      const command = [process.execPath, '--eval', code, 'x', '--json']
      const { stdout } = await kyberscope(...dashes, ...command)
      assert.equal(stdout, '--json\n')
    }
  })

  test('NODE_OPTIONS and the other variables are kept', async () => {
    const code = 'console.log(process.title, process.env.OTHER)'
    const args = [cli, '--', process.execPath, '--eval', code]
    const env = { NODE_OPTIONS: '--title=mine', OTHER: 'yes' }
    assert.equal((await execute(process.execPath, args, { env })).stdout, 'mine yes\n')
  })

  test('the file to load can have spaces, quotes and backslashes in its path', () => {
    const file = join(folder, windows ? 'my file.cjs' : 'my "file" \\ here.cjs')
    writeFileSync(file, "console.log('loaded')")
    for (const existing of [undefined, '', '--no-warnings']) {
      const env = { ...process.env, NODE_OPTIONS: withPreload(existing, file) }
      const options = { env, encoding: 'utf8' } as const
      assert.equal(spawnSync(process.execPath, ['--eval', ''], options).stdout, 'loaded\n')
    }
    assert.equal(withPreload('--a', 'C:\\x\\p.cjs'), '--a --require C:\\x\\p.cjs')
    assert.equal(withPreload('', 'C:\\my x\\p.cjs'), '--require "C:\\\\my x\\\\p.cjs"')
    const once = withPreload('--no-warnings')
    assert.equal(withPreload(once), once)
  })

  test('scripts of package.json', async () => {
    writeFileSync(join(folder, 'package.json'), '{"scripts":{"hello":"node -p 6*7"}}')
    const { stdout } = await kyberscope('--', 'npm', '--prefix', folder, 'run', '--silent', 'hello')
    assert.equal(stdout, '42\n')
  })

  test('one that does not exist, or that is not Node.js', async () => {
    const missing = await kyberscope('--', 'there-is-no-such-command')
    assert.equal(missing.code, 2)
    assert.match(missing.stderr, /There is no command "there-is-no-such-command"/)

    // Node.js answers this one without loading anything, like any other program would.
    const other = await kyberscope('--', process.execPath, '--version')
    assert.equal(other.code, 2)
    assert.match(other.stderr, /did not start any Node\.js process/)
  })

  test('a signal reaches it', { skip: windows }, async () => {
    const code = `
      process.on('SIGTERM', () => { console.log('stopping'); process.exit(3) })
      setInterval(() => {}, 1000)
      process.kill(process.ppid, 'SIGTERM')`
    const { stdout, code: exit } = await kyberscope(...node(code))
    assert.equal(stdout, 'stopping\n')
    assert.equal(exit, 3)
  })

  test('it can end before the processes it started', hybrid, async () => {
    const port = await serve()
    /** Starts another process and ends as soon as that one runs. */
    const leave = (code: string) => `
      import { spawn } from 'node:child_process'
      const args = ['--eval', ${JSON.stringify(`console.log('ready'); ${code}`)}]
      const stdio = ['ignore', 'pipe', 'ignore']
      const child = spawn(process.execPath, args, { detached: true, stdio })
      child.stdout.once('data', () => process.exit())`
    const request = `fetch('https://localhost:${port}/').then((r) => r.text())`
    const late = await watch(leave(`setTimeout(() => ${request}, 500)`))
    assert.deepEqual(
      late.report.hosts.map((host) => [host.port, host.status]),
      [[port, 'protected']],
    )
    assert.equal(late.report.unwatched, undefined)

    const { report } = await watch(leave('setTimeout(() => {}, 6000)'))
    assert.deepEqual(report.unwatched, [
      {
        name: '(a process that is still running)',
        reason: 'it did not end with the command, and its next connections are not seen',
      },
    ])
  })

  test('Ctrl+C in a terminal reaches it only once', { skip: windows }, async () => {
    // The terminal sends it to both processes. Here only kyberscope gets it, so the app must not.
    const code = `
      process.on('SIGINT', () => { console.log('again'); process.exit(3) })
      process.kill(process.ppid, 'SIGINT')
      setTimeout(() => {}, 500)`
    for (const stream of ['stdin', 'stdout', 'stderr', undefined]) {
      const terminal = stream ? `process.${stream}.isTTY = true` : ''
      const args = ['--import', `data:text/javascript,${terminal}`, cli, ...node(code)]
      const { stdout, code: exit } = await execute(process.execPath, args)
      assert.deepEqual([stdout, exit], stream ? ['', 0] : ['again\n', 3], stream)
    }
  })

  test('help, version and mistakes', async () => {
    assert.match((await kyberscope('--help')).stdout, /kyberscope \[options\] -- <command>/)
    assert.equal((await kyberscope('-v')).stdout, `${VERSION}\n`)
    for (const args of [[], ['--nope', '--', 'node'], ['--save']]) {
      const { code, stderr } = await kyberscope(...args)
      assert.equal(code, 2)
      assert.match(stderr, /kyberscope --help/)
    }
  })
})
