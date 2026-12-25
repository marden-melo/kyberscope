// Runs in every Node.js process and worker thread of the app, before the app's own code.
// It is CommonJS because `--require` comes before everything else, also before `--import`.
if (process.env['KYBERSCOPE_DIR']) {
  // When Node.js runs the TypeScript files directly, this is one of them too.
  const extension = __filename.endsWith('.cts') ? 'ts' : 'js'
  const folder = process.env['KYBERSCOPE_DIR']
  try {
    /* eslint-disable @typescript-eslint/no-require-imports -- it has to be done now */
    require(`./index.${extension}`)
    const { watchEscapes } = require(`./escapes.${extension}`) as typeof import('./escapes.ts')
    watchEscapes(folder, 'KYBERSCOPE_DIR')
    /* eslint-enable @typescript-eslint/no-require-imports */
  } catch (error) {
    // The app matters more than the report, which says that this process is not in it.
    try {
      const { code, name } = error as NodeJS.ErrnoException
      const note = {
        name: '(a Node.js process)',
        reason: `kyberscope could not start in it (${code ?? name})`,
      }
      const { appendFileSync } = process.getBuiltinModule('node:fs')
      appendFileSync(`${folder}/failed-${process.pid}.escapes`, `${JSON.stringify(note)}\n`)
    } catch {
      // The app can't write there, as with the permissions of Node.js.
    }
  }
}
