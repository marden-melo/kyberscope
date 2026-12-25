import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { readEscapes } from './escapes.ts'
import { withPreload } from './node-options.ts'
import { mergeReports, parseReport, RUNNING, type Report } from './report.ts'

export interface RunResult {
  /** The exit code of the command, or 128 plus the number of the signal that ended it. */
  code: number
  /** Undefined when the command never started a Node.js process that could be watched. */
  report: Report | undefined
}

/** Sent to every process of a terminal, so the command has already received them. */
const FROM_TERMINAL: readonly NodeJS.Signals[] = ['SIGINT', 'SIGQUIT']
const SIGNALS: readonly NodeJS.Signals[] = [...FROM_TERMINAL, 'SIGTERM', 'SIGHUP']

/** How long to wait for processes that end after the command. */
const LAST_WAIT_MS = 2000

/**
 * Runs a command and watches every Node.js process it starts.
 * With `quietStdout`, what the command prints goes to stderr.
 */
export async function run(
  command: readonly [string, ...string[]],
  { quietStdout = false } = {},
): Promise<RunResult> {
  const folder = mkdtempSync(join(tmpdir(), 'kyberscope-'))
  try {
    const [program, ...args] = command
    const child = await start(program, args, {
      stdio: ['inherit', quietStdout ? 2 : 'inherit', 'inherit'],
      env: {
        ...process.env,
        KYBERSCOPE_DIR: folder,
        NODE_OPTIONS: withPreload(process.env['NODE_OPTIONS']),
      },
    })
    const stop = passSignals(child)
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
    const isOver = await waitForOthers(folder)
    stop()
    const { exitCode, signalCode } = child
    const code = exitCode ?? 128 + (signalCode ? constants.signals[signalCode] : 0)
    return { code, report: collect(folder, isOver) }
  } finally {
    remove(folder)
  }
}

/** With Ctrl+C, the command can end before the processes it started. False if some still run. */
async function waitForOthers(folder: string): Promise<boolean> {
  const isRunning = (name: string) =>
    name.endsWith(RUNNING) && isAlive(Number(name.slice(0, -RUNNING.length)))
  for (const start = Date.now(); readdirSync(folder).some(isRunning); await sleep(50)) {
    if (Date.now() - start > LAST_WAIT_MS) return false
  }
  return true
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

function remove(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  } catch {
    // A process that still runs can be using it. It only has hosts, ports and TLS facts.
  }
}

function collect(folder: string, isOver: boolean): Report | undefined {
  const reports = readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .map((name) => parseReport(readFileSync(join(folder, name), 'utf8')))
  if (!reports.length) return undefined
  const unwatched = readEscapes(folder)
  if (!isOver) {
    const reason = 'it did not end with the command, and its next connections are not seen'
    unwatched.push({ name: '(a process that is still running)', reason })
  }
  return { ...mergeReports(reports), ...(unwatched.length && { unwatched }) }
}

/** The command decides what to do with a signal, and this process waits for it to end. */
function passSignals(child: ChildProcess): () => void {
  // Any of them can be a pipe or a file, as in `echo | kyberscope -- node app.js`.
  const inTerminal = [process.stdin, process.stdout, process.stderr].some(({ isTTY }) => isTTY)
  const forward = (signal: NodeJS.Signals) => {
    if (!inTerminal || !FROM_TERMINAL.includes(signal)) child.kill(signal)
  }
  for (const signal of SIGNALS) process.on(signal, forward)
  return () => SIGNALS.forEach((signal) => process.off(signal, forward))
}

async function start(program: string, args: string[], options: SpawnOptions) {
  const windows = process.platform === 'win32'
  try {
    return await spawned(spawn(program, args, options))
  } catch (error) {
    // On Windows, commands such as npm are scripts that only the shell can run.
    // They are not found, or are refused as invalid when written as npm.cmd.
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'ENOENT' && !(windows && code === 'EINVAL')) throw error
    if (windows && (await onWindowsPath(program))) {
      // In quotes, npm.cmd would look for npm in the current folder instead of its own.
      const name = /^[\w.-]+$/.test(program) ? program : `"${program}"`
      const line = [name, ...args.map((arg) => `"${arg.replaceAll('"', '""')}"`)].join(' ')
      return spawned(spawn(line, { ...options, shell: true }))
    }
    throw new Error(`There is no command "${program}".`, { cause: error })
  }
}

async function spawned(child: ChildProcess): Promise<ChildProcess> {
  await once(child, 'spawn')
  return child
}

async function onWindowsPath(program: string): Promise<boolean> {
  const [code] = (await once(spawn('where', ['/q', program]), 'exit')) as [number | null]
  return code === 0
}
