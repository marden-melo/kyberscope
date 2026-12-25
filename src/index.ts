/**
 * Starts watching as soon as it is loaded, as in `node --import kyberscope app.js`, and prints
 * the report when the process ends.
 */
import { randomUUID } from 'node:crypto'
import { renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { isatty } from 'node:tty'
import {
  BroadcastChannel,
  isMainThread,
  receiveMessageOnPort,
  type MessagePort,
} from 'node:worker_threads'
import { formatReport } from './format.ts'
import { addOutcome, emptyReport, RUNNING, type Outcome, type Report } from './report.ts'
import { quietly, watchTls } from './watch.ts'

export { formatReport, type FormatOptions } from './format.ts'
export type { Cause, HostReport, Outcome, Report, Status, Unwatched } from './report.ts'

/** What a worker thread tells the main thread. */
interface Seen {
  host: string
  port: number | null
  outcome: Outcome
}

interface Watcher {
  report: Report
  /** Adds what was seen but is still waiting. */
  flush: () => void
}

const NAME = 'kyberscope'
const STDERR = 2
/** The command line and a second copy of the package must not start it twice. */
const shared = globalThis as { [key: symbol]: Watcher | undefined }
const key = Symbol.for(NAME)

/**
 * What was seen up to now. In the main thread it includes the worker threads, and in a worker
 * thread only its own connections.
 */
export function getReport(): Report {
  shared[key]?.flush()
  return structuredClone(shared[key]?.report ?? emptyReport())
}

if (!shared[key]) quietly(() => (shared[key] = start(emptyReport())))

function start(report: Report): Watcher {
  // The channel must not keep the process alive.
  const channel = new BroadcastChannel(NAME)
  channel.unref()

  if (!isMainThread) {
    const flush = watchTls((host, port, outcome) => {
      addOutcome(report, host, port, outcome)
      channel.postMessage({ host, port, outcome } satisfies Seen)
    })
    process.on('exit', flush)
    return { report, flush }
  }

  const folder = process.env['KYBERSCOPE_DIR']
  const file = folder && join(folder, `${randomUUID()}.json`)
  const running = folder && join(folder, `${process.pid}${RUNNING}`)
  // Written on every news, because a process that is killed has no last moment.
  const save = () => {
    if (!file) return
    writeFileSync(`${file}.tmp`, JSON.stringify(report))
    renameSync(`${file}.tmp`, file)
  }
  const add = ({ host, port, outcome }: Seen) => {
    if (addOutcome(report, host, port, outcome)) save()
  }
  const color = isatty(STDERR) && !process.env['NO_COLOR']

  const flush = watchTls((host, port, outcome) => add({ host, port, outcome }))
  channel.onmessage = (event) => quietly(() => add((event as { data: Seen }).data))
  channel.unref()
  process.on('exit', () =>
    quietly(() => {
      flush()
      // Messages that arrived while the process was ending. The types forget that Node.js
      // takes a BroadcastChannel here.
      const port = channel as unknown as MessagePort
      for (let next; (next = receiveMessageOnPort(port));) add(next.message as Seen)
      if (running) rmSync(running, { force: true })
      else writeSync(STDERR, `\n${formatReport(report, { color })}\n`)
    }),
  )
  quietly(() => {
    save()
    if (running) writeFileSync(running, '')
  })
  return { report, flush }
}
