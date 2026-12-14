# Security policy

Sentinel processes medical claim documents and communicates with a model provider. This policy covers vulnerabilities in Sentinel's code and deployment configuration.

## Supported versions

Security fixes target the current `main` branch; older commits and custom deployments do not have a separate maintenance commitment. Include the exact commit in reports. Anomaly indicators and model findings have not been clinically validated.

## Reporting a vulnerability

Do not publish vulnerability details in a public issue or pull request.

Use [GitHub private vulnerability reporting](https://github.com/Kurondt/LTKA_Tugas-Akhir/security/advisories/new) when it is enabled for this repository. If the private form is unavailable, open an issue titled **Private security reporting channel requested**, with no vulnerability details, and ask a maintainer to establish a private channel before sharing the report.

Include the following in the private report:

- A description of the vulnerability, affected component, and concrete impact.
- The Sentinel commit and relevant runtime versions, operating system, and deployment mode.
- Minimal reproduction steps using synthetic records and an isolated test deployment.
- Expected and observed behavior, with redacted logs or screenshots when useful.
- A suggested fix or mitigation, if available.

Do not send provider API keys, database credentials, real patient records, participant identifiers, private provider URLs, or unredacted claim and reference text. If a credential was exposed, revoke or rotate it through its issuer and remove it from shared material.

## Testing scope

Test only a deployment you own or an environment for which you have explicit permission. Use synthetic data and your own model-provider account. Avoid tests that disrupt shared services, incur unexpected provider charges, or access another person's records. Third-party provider services and infrastructure require their own authorization and reporting process.

## Current security boundaries

| Boundary             | Current behavior and limitation                                                                                                                                                                                                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User access          | With `AUTH_ENABLED=true`, sessions protect application endpoints. Verifiers access their own claims and uploads; admins access all claims. Shared reference PDFs are readable by signed-in users. Unowned claims are admin-only. `AUTH_ENABLED=false` disables account isolation and must not be used to expose medical records. |
| Persistence          | Go stores extracted text, structured claims, reference chunks, reports, and reviewer notes in PostgreSQL. With file storage enabled, original claim and reference PDFs are retained in the configured storage. Sentinel does not manage encryption or backup protection.                                                         |
| Model provider       | The Python worker sends relevant document and reference text to the configured endpoint; vision OCR sends images. Provider retention and access controls depend on that provider.                                                                                                                                                |
| Provider credentials | Credentials belong in server-side environment configuration. The browser communicates with Go and must not receive provider keys.                                                                                                                                                                                                |
| Internal worker      | Python processing endpoints accept the configured `INTERNAL_API_TOKEN` from Go. Configure a strong token; an empty token does not protect this boundary. Compose keeps the worker inside its network; other deployments should likewise restrict worker access to the Go API.                                                    |
| Uploaded evidence    | Documents, references, and model output are untrusted. Schema checks and source/quote validation reject some invalid output; they do not establish clinical correctness or guarantee prompt-injection resistance.                                                                                                                |
| Review results       | Scores are uncalibrated review priorities. Neither a score nor a model explanation establishes fraud or medical appropriateness. Human review remains necessary.                                                                                                                                                                 |

The supplied Compose port mappings bind to loopback for development. For server deployments, expose the application through authenticated HTTPS ingress and keep internal services private. Deployments handling sensitive records also need protected storage and backups and an appropriate data-handling policy before use.

## Coordination and disclosure

Reports are reviewed on a best-effort basis; no response or resolution timeframe is guaranteed. Maintainers may request a smaller reproduction or clarify the affected trust boundary. Coordinate publication of exploit details privately so a fix or mitigation can be assessed first. Reporter credit can be discussed as part of that coordination.

Documented implementation limitations remain important deployment constraints. A report should distinguish an existing limitation from a reproducible flaw in an implemented control. General feature requests belong in public issues without sensitive details. Dependency vulnerabilities that affect Sentinel's actual behavior are welcome with an explanation of the affected path.
