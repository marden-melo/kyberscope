import { styleText } from 'node:util'
import { hostName, type Comparison, type HostReport, type Report, type Status } from './report.ts'

const LABEL: Record<Status, string> = {
  protected: 'protected',
  'not-yet': 'not yet',
  'switched-off': 'switched off',
  unknown: 'unknown',
}

const COLOR = {
  protected: 'green',
  'not-yet': 'yellow',
  'switched-off': 'red',
  unknown: 'dim',
} as const

export interface FormatOptions {
  /** Default: false. */
  color?: boolean
}

/** The report as text, with one line per host. */
export function formatReport(report: Report, { color = false }: FormatOptions = {}): string {
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text
  const { runtimes, hosts, unwatched = [] } = report
  const versions = runtimes.map(({ node, openssl }) => `Node.js ${node}, OpenSSL ${openssl}`)
  const lines = [`${paint('bold', 'kyberscope')}  ${versions.join('; ')}`, '']
  const missing = unwatched.map(({ name, reason }) => `  ${name}  ${reason}`)
  if (missing.length) {
    missing.unshift('', paint('yellow', 'Not watched, so their connections are not here:'))
  }
  if (!hosts.length) {
    const where = missing.length ? ' in what was watched' : ''
    return [...lines, `No outgoing TLS connections were seen${where}.`, ...missing].join('\n')
  }

  const width = Math.max(...hosts.map((item) => hostName(item).length))
  for (const item of hosts) {
    const label = paint(COLOR[item.status], LABEL[item.status].padEnd('switched off'.length))
    lines.push(`${hostName(item).padEnd(width)}  ${label}  ${describe(item)}`)
  }
  const count = hosts.filter(({ status }) => status === 'protected').length
  const summary = `${count} of ${plural(hosts.length)} with a post-quantum key exchange.`
  return [...lines, '', `${summary} Certificates are not checked.`, ...missing].join('\n')
}

function describe({ status, outcomes }: HostReport): string {
  const [first] = outcomes
  const others = new Set(outcomes.slice(1).map((outcome) => outcome.status))
  const note =
    status !== 'protected' && others.has('protected') ? ' (other connections were protected)' : ''
  return first!.reason + note
}

/** What changed since the baseline, as text. */
export function formatComparison({ lost, unchecked }: Comparison): string {
  const lines: string[] = []
  if (lost.length) {
    lines.push('No longer protected:')
    for (const item of lost) lines.push(`  ${hostName(item)}  ${describe(item)}`)
  } else {
    lines.push('No host lost the protection it had in the baseline.')
  }
  if (unchecked.length) {
    const names = unchecked.map(hostName).join(', ')
    lines.push(`Protected in the baseline but not checked in this run: ${names}`)
  }
  return lines.join('\n')
}

const plural = (count: number) => `${count} host${count === 1 ? '' : 's'}`
