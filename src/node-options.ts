import { fileURLToPath } from 'node:url'

// When Node.js runs the TypeScript files directly, the preload is one of them too.
const extension = import.meta.url.endsWith('.ts') ? 'cts' : 'cjs'
const preload = fileURLToPath(new URL(`./preload.${extension}`, import.meta.url))

/**
 * Adds the preload to the options that are already there. It goes last because some tools
 * keep only the last `--require`.
 */
export function withPreload(existing: string | undefined, file = preload): string {
  // Inside double quotes, Node.js reads a backslash as an escape.
  const value = /[\s"]/.test(file) ? `"${file.replace(/["\\]/g, '\\$&')}"` : file
  const option = `--require ${value}`
  if (!existing?.trim()) return option
  return existing.includes(option) ? existing : `${existing} ${option}`
}
