// Runs in every Node.js process and worker thread of the app, before the app's own code.
// It is CommonJS because `--require` comes before everything else, also before `--import`.
if (process.env['KYBERSCOPE_DIR']) {
  try {
    // When Node.js runs the TypeScript files directly, this is one of them too.
    const extension = __filename.endsWith('.cts') ? 'ts' : 'js'
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require(`./index.${extension}`)
  } catch {
    // The app matters more than the report.
  }
}
