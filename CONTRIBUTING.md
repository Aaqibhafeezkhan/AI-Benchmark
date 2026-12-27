# Contributing to AI-Benchmark

Thanks for contributing. AI-Benchmark runs open models locally in the visitor's browser using WebLLM and WebGPU. Keep provider behavior, local-data boundaries, model metadata, and static-export compatibility accurate.

## Development setup

Use Node.js 20 (or the version recorded in `.nvmrc`) and npm.

```bash
git clone https://github.com/Aaqibhafeezkhan/AI-Benchmark.git
cd AI-Benchmark
npm ci
npm run dev
```

Open the local URL printed by Next.js. Model initialization requires a supported WebGPU browser and GPU. The first run downloads public model assets.

## Project conventions

- Keep UI components under `components/` and shared benchmark logic under `lib/`.
- Keep benchmark case metadata in `lib/benchmarks.ts` and model metadata in the existing model catalogue.
- Preserve the distinction between the benchmark source directory and an executed/scored benchmark suite. Do not present catalogue metadata or example prompts as official scores.
- Keep run history and theme preferences browser-local as currently documented.
- Preserve the local inference boundary. Do not add hosted inference, provider credentials, telemetry, or prompt upload behavior without a separate design issue and explicit maintainer agreement.
- Respect upstream licenses for model weights, benchmark datasets, and linked evaluation suites. Verify license terms before copying or redistributing material.
- Keep static export compatibility and the `/AI-Benchmark` base path.

## Validation

Run the existing checks before opening a pull request:

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

When changing model loading or WebGPU behavior, include manual browser validation on a supported device and describe the environment. Do not include personal prompts, credentials, or private data in test fixtures.

## Contribution workflow

1. Search open issues and pull requests before starting work.
2. For an issue, describe your intended approach first when the acceptance criteria leave room for different designs.
3. Keep one issue and one focused pull request together. Use `Closes #<issue-number>` when the PR completes the issue.
4. Add tests for parsing, scoring, provider errors, state persistence, and other behavior changed by the PR.
5. Use a Conventional Commit subject and sign off each commit with `git commit -s`.
6. Complete the pull request template and report the checks you actually ran.

Do not commit API keys, browser profile data, cached model weights, generated exports, or real user prompts.

## GitHub Actions and deployment

The existing GitHub Pages workflow is manual-only. It does not run on pull requests, pushes, or merges. To validate and deploy the current `main` branch, open **Actions → Deploy → Run workflow**, select `main`, and start the run. The workflow runs lint, typecheck, tests, and the static build before publishing `out/`.

For a local static preview:

```bash
npm run build
npx serve out
```

## Community policies

- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Support](SUPPORT.md)
- [License](LICENSE)
