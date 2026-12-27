# kyberscope

O Kyberscope observa um app Node.js em execução e mostra quais das suas conexões TLS de saída usam uma troca de chaves pós-quântica, e por que as outras não usam.

[![CI](https://github.com/marden-melo/kyberscope/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/kyberscope/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/kyberscope)](https://www.npmjs.com/package/kyberscope)

[English](https://github.com/marden-melo/kyberscope/blob/main/README.md)

As versões recentes do Node.js oferecem `X25519MLKEM768` em toda conexão TLS 1.3. O uso depende do servidor, e uma configuração antiga no seu código ou em uma dependência basta para desligar isso sem nenhum aviso.

Este é um pequeno app Express que chama quatro serviços:

```
$ npx kyberscope -- node server.cjs

kyberscope  Node.js 24.21.0, OpenSSL 3.5.8

api.github.com       switched off  turned off by ecdhCurve: 'prime256v1'
api.mercadopago.com  not yet       the app offered X25519MLKEM768, the server chose X25519
api.stripe.com       protected     X25519MLKEM768
viacep.com.br        not yet       the app offered X25519MLKEM768, the server chose X25519

1 of 4 hosts with a post-quantum key exchange. Certificates are not checked.
```

A saída é real, de 23 de dezembro de 2026. O app define `ecdhCurve` de propósito na chamada ao GitHub.

## Como usar

Coloque o seu comando depois de `--`. O relatório sai quando ele termina, inclusive com Ctrl+C ou depois de um erro fatal:

```sh
npx kyberscope -- node app.js
npx kyberscope -- npm test
```

Ele inclui as worker threads e os processos Node.js que o seu comando abre. Se eles continuam depois do seu comando, o Kyberscope espera por eles até 2 segundos, e o relatório avisa quando algum ainda está em execução. Nada muda no seu código.

Se o pacote estiver instalado no projeto, você também pode carregá-lo por conta própria. O relatório sai quando o processo termina sozinho. Ele inclui as worker threads, mas não os outros processos que o app abre, e não os lista:

```sh
node --import kyberscope app.js
```

Para ver a qualquer momento, peça no seu código:

```js
import { formatReport, getReport } from 'kyberscope'

console.log(formatReport(getReport()))
```

A observação começa na importação, então importe antes de qualquer coisa que abra conexões.

## O que cada linha quer dizer

| Resultado      | Motivo                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------- |
| `protected`    | Protegida: a troca de chaves usou ML-KEM, sozinho ou junto com um grupo clássico         |
| `not yet`      | Ainda não: o servidor recebeu a oferta e escolheu outra coisa, ou o seu Node.js não tem  |
| `switched off` | Desligada: uma configuração tirou, como `ecdhCurve`, `maxVersion` ou a do OpenSSL        |
| `unknown`      | Desconhecida: não houve conexão TLS, ou não deu para saber qual troca de chaves ela usou |

O Kyberscope não chuta a causa. Ele monta em memória a primeira mensagem de uma conexão com as mesmas configurações do seu app, sem se conectar a nada, e lê o que é oferecido ali. Depois testa as configurações uma por uma para achar qual delas remove a oferta. Quando isso não prova nada, a linha diz que a causa é desconhecida.

Se a linha disser que o app ofereceu o grupo depois de outro em `ecdhCurve` (`after … in ecdhCurve`), coloque-o primeiro ali: alguns servidores seguem essa ordem.

Se um endereço teve conexões com resultados diferentes, a linha mostra o pior. Uma tentativa que falhou só conta se não houver mais nada.

## Para continuar assim

Salve um relatório e compare as próximas execuções com ele:

```sh
npx kyberscope --save kyberscope.json -- npm test
npx kyberscope --baseline kyberscope.json -- npm test
```

O segundo comando termina com 1 se um endereço que estava protegido deixou de estar. Os endereços que essa execução não acessou são listados, mas não causam falha. Com `--strict` eles causam, assim como um processo que não pôde ser observado ou que continua depois do seu comando.

| Opção                  |                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `--save <arquivo>`     | Salva o relatório, para usar como referência                                            |
| `--baseline <arquivo>` | Falha se um endereço protegido nesse relatório deixou de estar                          |
| `--strict`             | Falha também se um endereço protegido não foi acessado ou um processo não foi observado |
| `--json`               | Mostra o relatório em JSON. O que o seu comando imprime passa a sair no stderr          |

O código de saída do seu comando é mantido. Se ele for 0, o Kyberscope termina com 1 quando um endereço perdeu a proteção ou o `--strict` achou algo faltando, e com 2 quando não conseguiu fazer o que você pediu.

## O que ele faz com o seu app

Ele envolve `tls.connect` e `tls.createSecureContext` e escuta cada socket até a conexão se completar. Não muda opções, não abre conexões e não trata erros no seu lugar. Guarda o endereço, a porta e os dados do TLS, nunca caminhos, cabeçalhos, conteúdo ou chaves.

## Limites

- **Ele só olha a troca de chaves.** É a parte que impede que algo gravado hoje seja lido no futuro. Certificados e assinaturas são outro assunto, e uma linha `protected` não torna um app seguro contra computadores quânticos.
- Precisa do Node.js 22.18 ou mais novo. Os grupos pós-quânticos vêm com o OpenSSL 3.5, ou seja, com o Node.js 22.20, 24.5 ou mais novo. Nos anteriores, todas as linhas dizem isso.
- "The server" é quem responde à conexão. Pode ser uma CDN, um balanceador ou um proxy da empresa na frente do servidor real.
- Ele não vê conexões feitas fora de `tls.connect`: `new tls.TLSSocket()` usado diretamente, HTTP/3, módulos nativos e programas que não são Node.js.
- **Um processo ou worker thread que o seu app inicia com `env` próprio**, sem `NODE_OPTIONS`, ou um script do npm que substitui essa variável, não é observado. O relatório mostra esses casos em `Not watched`. Ele não vê os que são iniciados assim por um programa que não é Node.js.
- O que o seu próprio `NODE_OPTIONS` carrega com `--require` roda antes do Kyberscope. Se você mesmo o carrega com `--import`, isso vale para todo `--require`, e uma worker thread criada com `execArgv` próprio pode ficar de fora.
- Em `npx kyberscope -- npm test`, as conexões do próprio npm também aparecem.

Para testar um servidor de fora, sem um app, use uma ferramenta feita para isso, como [pqc-tls-check](https://www.npmjs.com/package/pqc-tls-check) ou [post-quantum-ready](https://www.npmjs.com/package/post-quantum-ready), ou o próprio OpenSSL 3.5:

```sh
openssl s_client -connect example.com:443 -groups X25519MLKEM768
```

## Como contribuir

O [CONTRIBUTING.md](https://github.com/marden-melo/kyberscope/blob/main/CONTRIBUTING.md) mostra onde fica cada coisa. Se o Kyberscope apontar uma causa errada, abra uma issue: esse é o erro mais importante aqui. Pode ser em português.

## Apoio

O Kyberscope é gratuito e vai continuar assim. Se ele ajudou você, dá para [apoiar pelo Mercado Pago](https://link.mercadopago.com.br/hangup) ou pelo [GitHub Sponsors](https://github.com/sponsors/marden-melo).

## Licença

[MIT](https://github.com/marden-melo/kyberscope/blob/main/LICENSE)
