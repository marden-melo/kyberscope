import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { readEscapes } from './escapes.ts'
import { withPreload } from './node-options.ts'
import { mergeReports, parseReport, type Report } from './report.ts'

export interface RunResult {
  /** The exit code of the command, or 128 plus the number of the signal that ended it. */
  code: number
  /** Undefined when the command never started a Node.js process that could be watched. */
  report: Report | undefined
}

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
    stop()
    const { exitCode, signalCode } = child
    const code = exitCode ?? 128 + (signalCode ? constants.signals[signalCode] : 0)
    return { code, report: collect(folder) }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

function collect(folder: string): Report | undefined {
  const reports = readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .map((name) => parseReport(readFileSync(join(folder, name), 'utf8')))
  if (!reports.length) return undefined
  const unwatched = readEscapes(folder)
  return { ...mergeReports(reports), ...(unwatched.length && { unwatched }) }
}

/** The command decides what to do with a signal, and this process waits for it to end. */
function passSignals(child: ChildProcess): () => void {
  const handlers = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((signal) => {
    const handler = () => {
      // Ctrl+C in a terminal already reaches the command.
      if (signal !== 'SIGINT' || !process.stdin.isTTY) child.kill(signal)
    }
    process.on(signal, handler)
    return [signal, handler] as const
  })
  return () => handlers.forEach(([signal, handler]) => process.off(signal, handler))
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
