# Security

Please report vulnerabilities in private, through [Report a vulnerability](https://github.com/marden-melo/kyberscope/security/advisories/new), and not in a public issue.

Fixes go into the latest version.

Kyberscope runs inside your app. It reads the host, the port and the TLS facts of each outgoing connection, and never paths, headers, bodies or keys. It sends nothing anywhere. While a command runs, its reports stay in a temporary folder that is deleted at the end.

A saved report has the names of the hosts that your app talks to. Think about that before you commit one to a public repository.
