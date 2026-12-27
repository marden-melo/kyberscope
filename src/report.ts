/**
 * - `protected`: the connection used a post-quantum key exchange.
 * - `not-yet`: it did not, and no setting of the app is to blame.
 * - `switched-off`: a setting of the app, or of its OpenSSL, took it away.
 * - `unknown`: no TLS connection was made, or Node.js did not say what was used.
 */
export type Status = 'protected' | 'not-yet' | 'switched-off' | 'unknown'

export type Cause = 'server' | 'runtime' | 'setting' | 'no-connection' | 'unknown'

/** One way in which a connection to a host ended up. */
export interface Outcome {
  status: Status
  /** Null when the connection is protected. */
  cause: Cause | null
  protocol: string | null
  /** The key exchange group. Null when it was TLS 1.2, or when it is not known. */
  group: string | null
  reason: string
}

export interface HostReport {
  host: string
  /** Null when the app connected through a socket of its own that has no port. */
  port: number | null
  /** The worst of the outcomes. A failed attempt only counts if there is nothing else. */
  status: Status
  outcomes: Outcome[]
}

/** A process or worker thread that ran without being watched, so its connections are missing. */
export interface Unwatched {
  name: string
  reason: string
}

export interface Report {
  format: 1
  runtimes: { node: string; openssl: string }[]
  hosts: HostReport[]
  /** Only there when something was not watched. */
  unwatched?: Unwatched[]
}

/** While a watched process runs, the folder of the command line has a file `<pid>.running`. */
export const RUNNING = '.running'

const WORST_FIRST: Status[] = ['switched-off', 'not-yet', 'unknown', 'protected']

/** A failed attempt exchanged no keys, so it goes last. */
const rank = ({ status, cause }: Outcome) =>
  cause === 'no-connection' ? WORST_FIRST.length : WORST_FIRST.indexOf(status)

export const emptyReport = (): Report => ({
  format: 1,
  runtimes: [{ node: process.versions.node, openssl: process.versions.openssl }],
  hosts: [],
})

export const hostName = ({ host, port }: Pick<HostReport, 'host' | 'port'>) =>
  port === 443 || port === null ? host : `${host}:${port}`

/** Adds what was seen to the report. Returns false when it already had it. */
export function addOutcome(
  report: Report,
  host: string,
  port: number | null,
  outcome: Outcome,
): boolean {
  let entry = report.hosts.find((item) => item.host === host && item.port === port)
  if (!entry) {
    entry = { host, port, status: outcome.status, outcomes: [] }
    report.hosts.push(entry)
    report.hosts.sort((a, b) => compare(a.host, b.host) || (a.port ?? 0) - (b.port ?? 0))
  }
  const { status, reason, protocol } = outcome
  const same = (item: Outcome) =>
    item.status === status && item.reason === reason && item.protocol === protocol
  if (entry.outcomes.some(same)) return false
  entry.outcomes.push(outcome)
  entry.outcomes.sort((a, b) => rank(a) - rank(b))
  entry.status = entry.outcomes[0]!.status
  return true
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Joins the reports of several threads or processes. */
export function mergeReports(reports: Report[]): Report {
  const merged: Report = { format: 1, runtimes: [], hosts: [] }
  for (const { runtimes, hosts } of reports) {
    for (const runtime of runtimes) {
      const { node, openssl } = runtime
      const same = (item: typeof runtime) => item.node === node && item.openssl === openssl
      if (!merged.runtimes.some(same)) merged.runtimes.push(runtime)
    }
    for (const { host, port, outcomes } of hosts) {
      for (const outcome of outcomes) addOutcome(merged, host, port, outcome)
    }
  }
  return merged
}

export interface Comparison {
  /** Protected in the baseline and seen without protection now. */
  lost: HostReport[]
  /** Protected in the baseline, but this run says nothing about them. */
  unchecked: HostReport[]
}

export function compareReports(baseline: Report, current: Report): Comparison {
  const result: Comparison = { lost: [], unchecked: [] }
  for (const before of baseline.hosts) {
    if (before.status !== 'protected') continue
    const now = current.hosts.find(({ host, port }) => host === before.host && port === before.port)
    if (!now || now.status === 'unknown') result.unchecked.push(before)
    else if (now.status !== 'protected') result.lost.push(now)
  }
  return result
}

/** Reads a report that was saved to a file. Throws when it is something else. */
export function parseReport(text: string): Report {
  const report = JSON.parse(text) as Partial<Report> | null
  const valid =
    report?.format === 1 &&
    Array.isArray(report.runtimes) &&
    Array.isArray(report.hosts) &&
    report.hosts.every((item) => typeof item?.host === 'string' && Array.isArray(item.outcomes))
  if (!valid) throw new Error('This is not a kyberscope report.')
  return report as Report
}
