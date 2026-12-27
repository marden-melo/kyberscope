# kyberscope

Kyberscope watches a running Node.js app and shows which of its outgoing TLS connections use a post-quantum key exchange, and why the others do not.

[![CI](https://github.com/marden-melo/kyberscope/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/kyberscope/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/kyberscope)](https://www.npmjs.com/package/kyberscope)

[Português](https://github.com/marden-melo/kyberscope/blob/main/README.pt-BR.md)

Recent versions of Node.js offer `X25519MLKEM768` in every TLS 1.3 connection. Whether it is used depends on the server, and one old setting in your code or in a dependency is enough to turn it off without a warning.

This is a small Express app that calls four services:

```
$ npx kyberscope -- node server.cjs

kyberscope  Node.js 24.21.0, OpenSSL 3.5.8

api.github.com       switched off  turned off by ecdhCurve: 'prime256v1'
api.mercadopago.com  not yet       the app offered X25519MLKEM768, the server chose X25519
api.stripe.com       protected     X25519MLKEM768
viacep.com.br        not yet       the app offered X25519MLKEM768, the server chose X25519

1 of 4 hosts with a post-quantum key exchange. Certificates are not checked.
```

The output is real, from December 23, 2026. The app sets `ecdhCurve` on purpose in the call to GitHub.

## Use it

Put your command after `--`. The report comes out when it ends, also with Ctrl+C or after a crash:

```sh
npx kyberscope -- node app.js
npx kyberscope -- npm test
```

It includes the worker threads and the Node.js processes that your command starts. If they go on after your command, Kyberscope waits up to 2 seconds for them, and the report says when one is still running. Nothing changes in your code.

If the package is installed in your project, you can also load it yourself. The report comes out when the process ends on its own. It includes the worker threads, but not the other processes that it starts, and it does not list them:

```sh
node --import kyberscope app.js
```

To see it at any moment, ask from your code:

```js
import { formatReport, getReport } from 'kyberscope'

console.log(formatReport(getReport()))
```

Importing it starts the watching, so import it before anything that connects.

## What each line means

| Result         | Why                                                                                    |
| -------------- | -------------------------------------------------------------------------------------- |
| `protected`    | The key exchange used ML-KEM, alone or with a classic group                            |
| `not yet`      | The server was offered it and chose something else, or your Node.js does not have it   |
| `switched off` | A setting took it away, such as `ecdhCurve`, `maxVersion` or an OpenSSL configuration  |
| `unknown`      | No TLS connection was made, or there was no way to tell which key exchange it had used |

Kyberscope does not guess the cause. It builds the first message of a handshake in memory with the same settings as your app, without connecting to anything, and reads what is offered there. Then it tries the settings one by one to find which of them removes it. When that proves nothing, the line says that the cause is unknown.

If the line says that the app offered it after another group in `ecdhCurve`, put it first there: some servers follow that order.

If a host had connections with different results, the line shows the worst one. A failed attempt only counts if there is nothing else.

## Keep it that way

Save a report and compare the next runs with it:

```sh
npx kyberscope --save kyberscope.json -- npm test
npx kyberscope --baseline kyberscope.json -- npm test
```

The second command exits with 1 if a host that was protected no longer is. Hosts that this run did not reach are listed but do not fail it. With `--strict` they do, and so does a process that could not be watched or that still runs after your command.

| Option              |                                                                        |
| ------------------- | ---------------------------------------------------------------------- |
| `--save <file>`     | Save the report, to use it as a baseline                               |
| `--baseline <file>` | Fail if a host that was protected in this report no longer is          |
| `--strict`          | Fail also if a protected host was not checked or a process not watched |
| `--json`            | Print the report as JSON. What your command prints then goes to stderr |

The exit code of your command is kept. If it is 0, Kyberscope exits with 1 when a host lost its protection or `--strict` found something missing, and with 2 when it could not do what you asked.

## What it does to your app

It wraps `tls.connect` and `tls.createSecureContext` and listens to each socket until its handshake is over. It does not change the options, open connections or handle errors for you. It keeps the host, the port and the TLS facts, never paths, headers, bodies or keys.

## Limits

- **It only looks at the key exchange.** That is the part that protects what is recorded today from being read later. Certificates and signatures are a separate matter, and a `protected` line does not make an app safe against quantum computers.
- It needs Node.js 22.18 or newer. The post-quantum groups come with OpenSSL 3.5, which means Node.js 22.20, 24.5 or newer. On older ones every line says so.
- "The server" is whatever answers the handshake. It can be a CDN, a load balancer or a company proxy in front of the real one.
- It does not see connections made outside `tls.connect`: `new tls.TLSSocket()` used directly, HTTP/3, native add-ons and programs that are not Node.js.
- **A process or worker thread that your app starts with an `env` of its own**, without `NODE_OPTIONS`, or an npm script that replaces that variable, is not watched. The report lists them under `Not watched`. It does not see the ones that a program that is not Node.js starts that way.
- What your own `NODE_OPTIONS` loads with `--require` runs before Kyberscope. If you load Kyberscope yourself with `--import`, every `--require` does, and a worker thread started with its own `execArgv` may not be watched.
- With `npx kyberscope -- npm test`, connections that npm itself makes are in the report too.

To check a server from the outside, without an app, use a tool made for that, such as [pqc-tls-check](https://www.npmjs.com/package/pqc-tls-check) or [post-quantum-ready](https://www.npmjs.com/package/post-quantum-ready), or OpenSSL 3.5 itself:

```sh
openssl s_client -connect example.com:443 -groups X25519MLKEM768
```

## Contributing

[CONTRIBUTING.md](https://github.com/marden-melo/kyberscope/blob/main/CONTRIBUTING.md) shows where things are. If Kyberscope gives a wrong cause, please open an issue: that is the bug that matters most here.

## Support

Kyberscope is free and will stay free. If it helped you, you can [support it on GitHub Sponsors](https://github.com/sponsors/marden-melo), from any country, or [through Mercado Pago](https://link.mercadopago.com.br/hangup) if you are in Brazil.

## License

[MIT](https://github.com/marden-melo/kyberscope/blob/main/LICENSE)
