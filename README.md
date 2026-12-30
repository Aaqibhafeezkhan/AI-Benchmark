# AI Benchmark

AI Benchmark is a static, browser-based model comparison workspace. It uses WebLLM to run selected open model variants locally through WebGPU, streams their responses side by side, and keeps a searchable directory of public evaluation suites.

## What it does

- Runs supported open models locally in the browser through WebLLM and WebGPU.
- Loads two selected models and sends them the same prompt.
- Streams responses and model download/loading progress.
- Supports manual accuracy, clarity, and speed scoring with configurable weights normalized to a 0-10 scale.
- Explains WebGPU compatibility requirements and initialization failures.
- Stores theme preference and a limited run history in browser storage.
- Saves reusable prompt presets in browser storage without sending them to a server.
- Provides a searchable directory of public evaluation suites.
- Supports static GitHub Pages export.

The app does not require a Hugging Face token, hosted inference endpoint, backend, or server-side secret. Prompt processing and generation happen in the visitor's browser after model assets have been downloaded.

## Run locally

Use Node.js 20 or the version recorded in `.nvmrc`.

```bash
git clone https://github.com/Aaqibhafeezkhan/AI-Benchmark.git
cd AI-Benchmark
npm ci
npm run dev
```

Open the local URL printed by Next.js.

## Quality checks

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

## Local inference and model downloads

WebLLM runs open model weights inside the browser and uses WebGPU for hardware acceleration. The app offers public prebuilt MLC model variants:

| Model | Approximate model memory |
| --- | ---: |
| Llama 3.2 1B Instruct | 879 MB |
| SmolLM2 360M Instruct | ~872 MB |
| SmolLM2 1.7B Instruct | ~1.8 GB |
| Llama 3.2 3B Instruct | 2.2 GB |

The first run downloads the selected model weights from public MLC assets. WebLLM uses the browser Cache API by default, so downloaded assets can be reused while the browser cache remains available. Loading two models requires enough GPU memory for both, in addition to browser and operating-system memory.

A WebGPU-compatible browser and supported GPU/driver are required. If no adapter is available, the application explains the requirement and does not silently fall back to remote inference.

Local inference removes per-request provider credentials and keeps prompts on-device. It does not provide cloud-scale model quality or guarantee identical performance across hardware. Model weights have their own licenses and terms; review each model's source and license before use.

## Theme preference, run history and prompt presets

The theme choice is saved in browser localStorage under `ai-benchmark:theme:v1`. Run history is saved under `ai-benchmark:run-history:v1`, with a maximum of 30 entries, including any configured scoring weights (saved runs without weights default to equal `1:1:1` weighting). JSON exports also include the active weights, normalized `0-10` score range, and per-model weighted scores. Both are browser-local and are cleared if the visitor clears site storage. Historical records are retained for viewing; only the current local WebLLM models can be selected for new runs.

Prompt presets are saved under `ai-benchmark:prompt-presets:v1` with a maximum of 20 presets, 60-character names and prompt text up to 4,000 characters. Names are trimmed, internal whitespace is collapsed and duplicates are rejected case-insensitively. Loading a preset only fills the prompt editor; it does not start a comparison or change the selected models. Stored data is validated on read and invalid entries are ignored.

Use **Import run JSON** to reopen a version 1 (`schemaVersion: 1`) or older unversioned export without running a model. The browser checks the 512 KiB file limit, timestamps, prompt, two model responses, scores and optional weights. The winner is recomputed from the scores and weights. A conflicting winner or unsupported file leaves history unchanged.

## Open benchmark directory

The benchmark directory links to public evaluation repositories across knowledge, reasoning, mathematics, instruction following, coding, software engineering, agents, long context, and safety. It is a source catalogue, not a benchmark runner. Official benchmark suites may require separately licensed datasets, isolated code execution, browser/desktop environments, and their own grading harnesses. Starter prompts are examples and must not be represented as official benchmark questions or scores.

The license shown in each card refers to upstream repository code where verified. Dataset content, model weights, and leaderboard terms can differ. Check the official source before downloading or redistributing data.

## GitHub Pages deployment

GitHub Pages deployment is **manual-only**. GitHub Actions does not run on pushes, pull requests, or merges. To publish the current `main` branch, open **Actions → Deploy → Run workflow**, select `main`, and start the workflow. The single job installs the locked dependencies, builds the static `out/` directory once, and publishes it to GitHub Pages. Run lint, typecheck, and tests locally as separate validation steps; they are not part of the deployment workflow.

For a local static preview:

```bash
npm run build
npx serve out
```

The static export uses the repository base path `/AI-Benchmark`.

## Project structure

- `components/CompareView.tsx`: local engine lifecycle, concurrent streaming, scoring, export/import, and run history.
- `components/PromptInput.tsx`: prompt, local prompt presets and local model selection.
- `components/ModelPane.tsx`: response streaming, progress, and copy action.
- `components/ScoringWeightsPanel.tsx`: configurable manual weights for accuracy, clarity, and speed.
- `components/ThemeToggle.tsx`: persistent light/dark preference.
- `lib/local-models.ts`: supported prebuilt WebLLM model variants.
- `components/BenchmarkLibrary.tsx`: searchable benchmark source directory.
- `lib/run-transfer.ts`: versioned exports and local JSON import validation.
- `lib/prompt-presets.ts`: prompt preset validation, limits and browser storage helpers.
- `lib/scoring.ts`: manual weighted scoring, weight validation, score normalization, and winner calculation.

See [Architecture](docs/ARCHITECTURE.md) for design details.

## Contributing and community

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Support](SUPPORT.md)

## License

This project is licensed under the [MIT License](LICENSE).


## Saved benchmark workflows

- Run a versioned prompt suite from JSON. Suites are limited to 50 cases, 4,000 characters per prompt and 128 KB total, and run sequentially so completed cases remain in history when a later case is cancelled.
- Compare any two saved runs side by side, including different model pairs, prompts, timings, responses and manual scores.
- Run history is stored locally, capped at the newest 30 entries, shown in pages of 10, and can be cleared after confirmation.
- Scoring weights are separately persisted after validation. Restoring a historical run does not overwrite the current preference.
- Each saved/exported run may include coarse environment metadata (WebGPU availability and a logical-core bucket). No GPU name, device identifier or raw hardware count is stored.
- Loaded local models can be unloaded after generation. Unloading cancels and waits for an active task before releasing the engine; saved history is unaffected.
