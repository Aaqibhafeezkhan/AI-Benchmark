# Architecture

## Overview

AI Benchmark is a static-exported Next.js application. The browser loads two prebuilt model variants through WebLLM, initializes one local inference engine, streams each model's response concurrently, and stores run history and theme preference in browser localStorage. No application server or inference API is involved.

## Runtime and model catalogue

`lib/local-models.ts` is the curated list of WebLLM prebuilt model identifiers. Each identifier is selected from the library's prebuilt application configuration. The list focuses on compact quantized models that are practical for browser inference.

The app checks for `navigator.gpu` and requests an adapter before allowing a comparison. If WebGPU is unavailable or no adapter is returned, the UI displays a compatibility explanation. It does not switch to a hosted provider.

## Engine lifecycle and generation

`components/CompareView.tsx` dynamically imports WebLLM only when the visitor starts a comparison. The selected pair is passed to `CreateMLCEngine` as one array so both models are loaded sequentially into the same engine. The initialization callback updates visible model download and loading progress. The engine is reused for later runs with the same pair; changing the pair unloads the previous engine before loading the new pair.

Both models receive the same user prompt through the OpenAI-compatible `engine.chat.completions.create` interface with streaming enabled and the model identifier specified for each request. The two async streams are consumed concurrently. WebLLM maintains a generation lock per loaded model, allowing requests for distinct loaded models to proceed independently. A single abort controller stops the active comparison and calls the engine interruption method. Model assets are fetched from public MLC assets and cached through the browser Cache API by default.

The first initialization may require a substantial download and GPU memory. Both model weights must fit on the visitor's device simultaneously. Download progress and initialization status are shown in the response panels. Performance and supported model sizes vary with browser, GPU, drivers, memory, and device thermal limits.

## Persistence and theme

The theme key is `ai-benchmark:theme:v1`. The selected value is applied to the document root's `data-theme` attribute and color scheme.

Run history uses `ai-benchmark:run-history:v1` and stores up to 30 runs newest first. It contains the prompt, model identifiers, generated responses, manual scores, optional scoring weights, and timing. `durationMs` stores response-generation time, measured with a monotonic clock after any engine setup, and `initializationDurationMs` stores engine setup separately (0 when an already-loaded engine is reused); legacy runs that only have `durationMs` remain readable and are labeled as recorded duration. Reads and writes are guarded against malformed data and unavailable storage. Restored historical runs remain readable even if their previous provider identifiers are no longer selectable for new comparisons, and runs saved without weights default to equal weights (`1:1:1`).

Prompt presets use `ai-benchmark:prompt-presets:v1` (`lib/prompt-presets.ts`): up to 20 entries with normalized 1 to 60 character names (unique case-insensitively), non-blank prompts up to 4,000 characters and ISO timestamps. Malformed entries are ignored on read; an unparsable or non-array value marks the list unreadable, and failed writes leave the in-memory list unchanged. Loading a preset only updates the prompt text in the editor and never starts a run or changes the selected models.

`lib/run-transfer.ts` exports `schemaVersion: 1` and accepts both version 1 and legacy unversioned JSON up to 512 KiB. It validates `exportedAt`, optional `createdAt`, `durationMs` (generation duration), `initializationDurationMs` (engine setup duration, exported separately and omitted for legacy runs), a non-empty prompt, two distinct models, responses, manual scores and any scoring weights. It recomputes the winner and rejects contradictory declarations. Imported runs get a new local ID and retain model labels. Only the latest pending read can update history, and starting inference or leaving the comparison cancels that update. Importing does not execute the prompt.

## Evaluation and scoring

The comparison view records streamed responses and supports manual accuracy, tone (displayed as Clarity), and speed scoring with configurable criterion weights (`lib/scoring.ts`). Equal weights (`{ accuracy: 1, tone: 1, speed: 1 }`) are used by default, and omitted criterion weights in partial weight configurations fall back to `1`.

Weights must be finite non-negative numbers with a positive sum; invalid weight configurations are rejected and leave the comparison unscored. Setting a criterion weight to `0` excludes that dimension from both the weighted score and completion requirements, while every criterion with weight `> 0` must be scored for both models before a winner is declared. Weighted totals are normalized to a consistent `0-10` score range regardless of weight magnitude, persisted with saved runs, and included in JSON exports alongside the score range and per-model weighted scores. Scores are subjective. The open benchmark directory is a source index only and does not execute official benchmark tasks or claim official scores.

## Static deployment

Next.js exports the application to `out` with base path `/AI-Benchmark`. GitHub Pages is configured to use GitHub Actions. The repository's single merge-only workflow runs dependency installation, lint, typecheck, tests, and static build after a pull request is merged into `main`. Only a successful build is uploaded and deployed.
