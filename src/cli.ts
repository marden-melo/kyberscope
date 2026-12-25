#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { formatComparison, formatReport } from './format.ts'
import { compareReports, hostName, parseReport, type Comparison, type Report } from './report.ts'
import { run } from './run.ts'
import { VERSION } from './version.ts'

const HELP = `
  Shows which outgoing TLS connections of a Node.js app use a post-quantum key exchange.

  Usage
    kyberscope [options] -- <command>

  Options
    --save <file>       save the report, to use it as a baseline
    --baseline <file>   fail if a host that was protected in this report no longer is
    --strict            fail also if a protected host was not checked, or a process not watched
    --json              print the report as JSON. What the command prints goes to stderr
    -h, --help
    -v, --version

  Exit code: the one of your command. If it is 0, then 1 when a host lost its protection
  or --strict found something missing, and 2 when kyberscope could not do what you asked.
`

class UsageError extends Error {}

const OPTIONS = {
  save: { type: 'string' },
  baseline: { type: 'string' },
  strict: { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const

async function main(args: string[]): Promise<number> {
  const [own, command] = split(args)
  const options = readOptions(own)
  if (options.help) return (console.log(HELP), 0)
  if (options.version) return (console.log(VERSION), 0)
  const [program, ...rest] = command
  if (!program) throw new UsageError('Say what to run, as in: kyberscope -- node app.js')

  // Read before running, so that a wrong path does not waste a run.
  const baseline = options.baseline === undefined ? undefined : readBaseline(options.baseline)
  const { code, report } = await run([program, ...rest], { quietStdout: options.json ?? false })
  if (!report) {
    console.error('\nkyberscope: the command did not start any Node.js process it could watch.')
    return code || 2
  }

  if (options.json) console.log(JSON.stringify(report, null, 2))
  else console.error(`\n${formatReport(report, { color: useColor() })}`)
  if (options.save !== undefined) save(options.save, report)
  const comparison = baseline && compareReports(baseline, report)
  if (comparison) console.error(`\n${formatComparison(comparison)}`)
  const missing = options.strict ? findMissing(report, comparison) : []
  if (missing.length) {
    console.error(`\nkyberscope: --strict fails because ${missing.join(' and ')}.`)
  }
  return code || (comparison?.lost.length || missing.length ? 1 : 0)
}

/** What this run can't answer for. */
function findMissing({ unwatched = [] }: Report, comparison?: Comparison): string[] {
  const missing: string[] = []
  if (comparison?.unchecked.length) {
    const names = comparison.unchecked.map(hostName).join(', ')
    missing.push(`the baseline has protected hosts that were not checked (${names})`)
  }
  if (unwatched.length) {
    const names = unwatched.map(({ name }) => name).join(', ')
    missing.push(`something could not be watched: ${names}`)
  }
  return missing
}

/** Everything after `--`, or after the first word that is not an option, is the command. */
function split(args: string[]): [own: string[], command: string[]] {
  let index = 0
  while (index < args.length) {
    const word = args[index]!
    if (word === '--') return [args.slice(0, index), args.slice(index + 1)]
    if (!word.startsWith('-')) break
    index += word === '--save' || word === '--baseline' ? 2 : 1
  }
  return [args.slice(0, index), args.slice(index)]
}

function readOptions(args: string[]) {
  try {
    return parseArgs({ args, options: OPTIONS }).values
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
}

function readBaseline(file: string): Report {
  try {
    return parseReport(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`Could not read the baseline ${file}: ${(error as Error).message}`, {
      cause: error,
    })
  }
}

function save(file: string, report: Report): void {
  try {
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
  } catch (error) {
    throw new Error(`Could not save the report: ${(error as Error).message}`, { cause: error })
  }
}

const useColor = () => Boolean(process.stderr.isTTY) && !process.env['NO_COLOR']

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (error: unknown) => {
    console.error(`kyberscope: ${(error as Error).message}`)
    if (error instanceof UsageError) console.error('See the options with: kyberscope --help')
    process.exitCode = 2
  },
)
