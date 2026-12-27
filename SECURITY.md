# Security Policy

## Supported development line

The `main` branch is the actively maintained development line.

## Reporting a vulnerability

Do not publish exploitable details in a public issue or pull request. Send a private report to [githubaaqibhafeezkhan@gmail.com](mailto:githubaaqibhafeezkhan@gmail.com) with the subject **AI-Benchmark security report**.

Include the affected commit or dependency, the relevant component, reproduction steps, and potential impact. Remove credentials, access tokens, private prompts, browser profile data, and unrelated personal information. Share only the minimum proof needed.

The project is maintained by an individual maintainer. Reports are reviewed on a best-effort basis; no fixed response-time or remediation SLA is promised.

## Security scope

The application performs inference in the browser using WebLLM and downloaded public model assets. Reports may concern unsafe content handling, dependency or supply-chain issues, malicious model assets, local browser storage, static export behavior, or unintended network transmission.

The application does not require a provider API token or operate a server-side inference endpoint. A report should explain any unexpected transmission of prompts or local data. Do not include real private prompts or credentials in public test cases.
