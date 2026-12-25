# Contributing

Thanks for helping. Issues and pull requests are welcome in English or Portuguese.

For a small fix, open the pull request directly. For a new option or a change in behavior, open an issue first.

## Set up

You need Node.js 22.18 or newer and [pnpm](https://pnpm.io/installation).

```sh
git clone https://github.com/YOUR-NAME/kyberscope
cd kyberscope
pnpm install
pnpm run check
```

`pnpm run check` runs the types, the lint and the tests, the same as CI. Node.js runs the TypeScript files directly, so there is nothing to build while you work:

```sh
node src/cli.ts -- node your-app.js
```

## Where things are

| File                  | What it does                                                            |
| --------------------- | ----------------------------------------------------------------------- |
| `src/watch.ts`        | Wraps `tls.connect` and listens to each socket                          |
| `src/settings.ts`     | Reads the TLS settings of the app that matter here                      |
| `src/offer.ts`        | Builds a ClientHello in memory and reads what it offers                 |
| `src/explain.ts`      | Decides the result and finds the cause                                  |
| `src/groups.ts`       | The TLS groups that include ML-KEM                                      |
| `src/report.ts`       | The report, how reports are joined and compared with a baseline         |
| `src/index.ts`        | What `--import` loads: starts watching, writes the report               |
| `src/preload.cts`     | What the command line loads in each process, before the app             |
| `src/escapes.ts`      | Finds the processes and threads that the app starts without the preload |
| `src/node-options.ts` | Adds the preload to `NODE_OPTIONS`                                      |
| `src/run.ts`          | Runs your command and collects the reports of its processes             |
| `src/cli.ts`          | The command line                                                        |
| `src/format.ts`       | The text it prints                                                      |

## Rules that keep it trustworthy

- **The app must not notice.** No changed options, no extra connections, no errors from here. The tests in "the app does not notice" run the same code with and without Kyberscope.
- **Do nothing heavy inside a socket event.** Node.js emits some of them from inside OpenSSL, and an error left there breaks the connection of the app. Finding the cause waits until the event is over.
- **No cause without proof.** If it can't be shown, the answer is "unknown".
- **No secrets.** Only hosts, ports and TLS facts go into a report.
- Kyberscope has no runtime dependencies and should stay that way.

## Pull requests

- One change per pull request.
- Fixing a bug? Add a test that fails without your fix.

You will get an answer, even if it is a no. If a week goes by in silence, leave a comment on the pull request.
