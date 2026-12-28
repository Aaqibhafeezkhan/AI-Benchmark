import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createSeededRandom, RESPONSE_TEMPLATES, streamResponse } from "./mock-engine"
import { parseSSEChunks, readSSEStream, type StreamChunkEvent } from "./stream-parser"
import {
  areEqualWeights,
  calculateWeightedScore,
  DEFAULT_SCORE_WEIGHTS,
  determineWinner,
  emptyScore,
  formatWeightedScore,
  normalizeScoreWeights,
  parseScoreWeightDrafts,
  resolveScoreWeights,
  sanitizeSavedRunWeights,
  SCORE_RANGE,
  validateScoreWeights,
} from "./scoring"
import {
  applyImportedRunToHistory,
  createRunExportPayload,
  MAX_IMPORT_BYTES,
  parseImportedRun,
  RUN_EXPORT_SCHEMA_VERSION,
  validateImportFileSize,
} from "./run-transfer"
import type { SavedRun } from "./types"
import { canTransitionBenchmarkRunStatus } from "./benchmark-contracts"
import { providerErrorMessage, providerNetworkErrorMessage } from "./provider-errors"
import { AVAILABLE_MODELS, RETIRED_MODELS, DEFAULT_PAIR, HF_MODELS } from "./models"
import { parseHuggingFaceModelCatalog } from "./hf-catalog"
import { LATEST_BENCHMARKS } from "./benchmarks"
import { createRunTimer, formatRunTiming } from "./run-timing"

async function collectMock(prompt: string, seed: number): Promise<string> {
  const controller = new AbortController()
  const chunks: string[] = []
  for await (const chunk of streamResponse(prompt, "precise", controller.signal, {
    random: createSeededRandom(seed),
    wait: async () => undefined,
  })) chunks.push(chunk)
  return chunks.join("")
}

async function* byteChunks(bytes: Uint8Array, chunkSize: number): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    yield bytes.slice(offset, offset + chunkSize)
  }
}

async function collectEvents(chunks: AsyncIterable<Uint8Array>): Promise<StreamChunkEvent[]> {
  const result: StreamChunkEvent[] = []
  for await (const event of parseSSEChunks(chunks)) result.push(event)
  return result
}

describe("mock engine", () => {
  it("returns identical text for identical input and seed", async () => {
    assert.equal(await collectMock("Explain deterministic tests", 42), await collectMock("Explain deterministic tests", 42))
  })

  it("reassembles streamed chunks to the complete template", async () => {
    const prompt = "Explain deterministic tests"
    assert.equal(await collectMock(prompt, 9), RESPONSE_TEMPLATES.precise(prompt))
  })

  it("stops producing chunks after cancellation", async () => {
    const controller = new AbortController()
    const iterator = streamResponse("A prompt", "precise", controller.signal, {
      random: () => 0,
      wait: async () => controller.abort(),
    })
    assert.equal((await iterator.next()).done, false)
    assert.equal((await iterator.next()).done, true)
  })
})

describe("SSE parser", () => {
  it("handles arbitrary byte splits, UTF-8 boundaries and [DONE]", async () => {
    const payload = 'data: {"choices":[{"delta":{"content":"Café €"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":" done"}}]}\n\ndata: [DONE]\n\n'
    const bytes = new TextEncoder().encode(payload)
    const expected = await collectEvents(byteChunks(bytes, bytes.length))
    const actual = await collectEvents(byteChunks(bytes, 1))
    assert.deepEqual(actual, expected)
    assert.equal(actual.map((event) => event.content ?? "").join(""), "Café € done")
    assert.equal(actual.at(-1)?.done, true)
  })

  it("ignores blank and malformed events without crashing", async () => {
    const payload = '\n\ndata: malformed-json\n\ndata: {"choices":[{"delta":{"content":"ok"}}]}\n\n\ndata: [DONE]\n\ndata: {"choices":[{"delta":{"content":"ignored"}}]}\n\n'
    const events = await collectEvents(byteChunks(new TextEncoder().encode(payload), 7))
    assert.deepEqual(events, [{ content: "ok", done: false }, { done: true }])
  })

  it("cancels a pending reader immediately when the signal aborts", async () => {
    const controller = new AbortController()
    let cancelled = false
    let resolvePullStarted!: () => void
    const pullStarted = new Promise<void>(resolve => {
      resolvePullStarted = resolve
    })
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        resolvePullStarted()
      },
      cancel() {
        cancelled = true
      },
    }, { highWaterMark: 0 })
    const iterator = readSSEStream(stream, controller.signal)
    const pending = iterator.next()

    await pullStarted
    controller.abort()

    assert.deepEqual(await pending, { done: true, value: undefined })
    assert.equal(cancelled, true)
    assert.equal(stream.locked, false)
    assert.deepEqual(await iterator.next(), { done: true, value: undefined })
  })

  it("cancels an already-aborted stream before starting to read", async () => {
    const controller = new AbortController()
    controller.abort()
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true
      },
    })

    const iterator = readSSEStream(stream, controller.signal)
    assert.deepEqual(await iterator.next(), { done: true, value: undefined })
    assert.equal(cancelled, true)
    assert.equal(stream.locked, false)
  })

  it("preserves upstream read errors and releases the reader lock", async () => {
    const failure = new Error("upstream stream failed")
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        throw failure
      },
    })
    const iterator = readSSEStream(stream)

    await assert.rejects(iterator.next(), error => error === failure)
    assert.equal(stream.locked, false)
  })

  it("flushes a final event without a trailing blank line", async () => {
    const bytes = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"last"}}]}')
    assert.deepEqual(await collectEvents(byteChunks(bytes, 5)), [{ content: "last", done: false }])
  })
})

describe("winner determination", () => {
  it("uses higher total score", () => {
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 8, tone: 7, speed: 9 },
      b: { accuracy: 7, tone: 7, speed: 8 },
    }), "a")
  })

  it("returns tie for equal totals", () => {
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 8, tone: 7, speed: 9 },
      b: { accuracy: 9, tone: 8, speed: 7 },
    }), "tie")
  })

  it("returns null while either model is unscored", () => {
    assert.equal(determineWinner(["a", "b"], { a: { accuracy: 10, tone: 10, speed: 10 }, b: emptyScore() }), null)
    assert.equal(determineWinner(["a", "b"], {}), null)
  })

  it("treats zero as a recorded score", () => {
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 0, tone: 0, speed: 0 },
      b: { accuracy: 1, tone: 1, speed: 1 },
    }), "b")
  })
})

describe("configurable scoring weights", () => {
  it("uses equal-weight defaults when weights are omitted or empty", () => {
    const omitted = validateScoreWeights(undefined)
    const empty = validateScoreWeights({})
    assert.equal(omitted.valid, true)
    assert.equal(empty.valid, true)
    if (omitted.valid && empty.valid) {
      assert.deepEqual(omitted.weights, DEFAULT_SCORE_WEIGHTS)
      assert.deepEqual(empty.weights, DEFAULT_SCORE_WEIGHTS)
      assert.equal(omitted.totalWeight, 3)
      assert.ok(Math.abs(omitted.normalizedWeights.accuracy + omitted.normalizedWeights.tone + omitted.normalizedWeights.speed - 1) < 1e-12)
    }
    assert.deepEqual(SCORE_RANGE, { min: 0, max: 10 })
    assert.equal(calculateWeightedScore({ accuracy: 9, tone: 6, speed: 6 }), 7)
  })

  it("fills omitted partial weight fields with the default weight of 1", () => {
    const partial = validateScoreWeights({ accuracy: 3 })
    assert.equal(partial.valid, true)
    if (partial.valid) {
      assert.deepEqual(partial.weights, { accuracy: 3, tone: 1, speed: 1 })
      assert.deepEqual(partial.normalizedWeights, { accuracy: 0.6, tone: 0.2, speed: 0.2 })
    }
    assert.equal(calculateWeightedScore({ accuracy: 10, tone: 5, speed: 5 }, { accuracy: 3 }), 8)
  })

  it("applies custom weights and normalizes scores to the 0-10 range", () => {
    const scores = {
      a: { accuracy: 9, tone: 5, speed: 5 },
      b: { accuracy: 6, tone: 9, speed: 9 },
    }
    assert.equal(determineWinner(["a", "b"], scores), "b")
    assert.equal(determineWinner(["a", "b"], scores, { accuracy: 3, tone: 1, speed: 1 }), "a")

    const scaledSmall = calculateWeightedScore(scores.a, { accuracy: 3, tone: 1, speed: 1 })
    const scaledLarge = calculateWeightedScore(scores.a, { accuracy: 60, tone: 20, speed: 20 })
    assert.equal(scaledSmall, 7.4)
    assert.equal(scaledLarge, 7.4)
    assert.equal(determineWinner(["a", "b"], scores, { accuracy: 60, tone: 20, speed: 20 }), "a")
  })

  it("excludes zero-weighted criteria from totals and completion checks", () => {
    const weights = { accuracy: 2, tone: 1, speed: 0 }
    assert.equal(calculateWeightedScore({ accuracy: 8, tone: 5, speed: 10 }, weights), 7)
    assert.equal(calculateWeightedScore({ accuracy: 8, tone: 5, speed: null }, weights), 7)
    assert.equal(calculateWeightedScore({ accuracy: 8, tone: null, speed: 10 }, weights), null)
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 8, tone: 7, speed: null },
      b: { accuracy: 7, tone: 7, speed: 10 },
    }, weights), "a")
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 8, tone: null, speed: 10 },
      b: { accuracy: 7, tone: 7, speed: 10 },
    }, weights), null)
  })

  it("treats zero scores as valid numeric values under weighted scoring", () => {
    assert.equal(calculateWeightedScore({ accuracy: 0, tone: 0, speed: 0 }, { accuracy: 3, tone: 2, speed: 1 }), 0)
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 0, tone: 10, speed: 10 },
      b: { accuracy: 1, tone: 0, speed: 0 },
    }, { accuracy: 1, tone: 0, speed: 0 }), "b")
  })

  it("detects ties accurately for custom integer and decimal weights", () => {
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 9, tone: 6, speed: 5 },
      b: { accuracy: 7, tone: 9, speed: 5 },
    }, { accuracy: 3, tone: 2, speed: 1 }), "tie")

    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 1, tone: 2, speed: 3 },
      b: { accuracy: 2, tone: 3, speed: 2 },
    }, { accuracy: 0.1, tone: 0.2, speed: 0.3 }), "tie")
  })

  it("rejects invalid weight configurations deterministically", () => {
    const invalidInputs: unknown[] = [
      { accuracy: 0, tone: 0, speed: 0 },
      { accuracy: -1, tone: 1, speed: 1 },
      { accuracy: Number.NaN, tone: 1, speed: 1 },
      { accuracy: Number.POSITIVE_INFINITY, tone: 1, speed: 1 },
      { accuracy: Number.NEGATIVE_INFINITY, tone: 1, speed: 1 },
      { accuracy: 1e308, tone: 1e308, speed: 1 },
      null,
      [1, 1, 1],
      "invalid",
      { accuracy: "2", tone: 1, speed: 1 },
    ]
    for (const invalid of invalidInputs) {
      const result = validateScoreWeights(invalid)
      assert.equal(result.valid, false)
      if (!result.valid) assert.ok(result.error.length > 0)
      assert.deepEqual(resolveScoreWeights(invalid), DEFAULT_SCORE_WEIGHTS)
    }

    assert.equal(normalizeScoreWeights({ accuracy: 0, tone: 0, speed: 0 }), null)
    assert.equal(calculateWeightedScore({ accuracy: 8, tone: 8, speed: 8 }, { accuracy: -1, tone: 1, speed: 1 }), null)
    assert.equal(determineWinner(["a", "b"], {
      a: { accuracy: 9, tone: 9, speed: 9 },
      b: { accuracy: 5, tone: 5, speed: 5 },
    }, { accuracy: 0, tone: 0, speed: 0 }), null)
  })

  it("returns null for incomplete scores or invalid model pairs", () => {
    const weights = { accuracy: 2, tone: 1, speed: 1 }
    assert.equal(determineWinner(["a"], { a: { accuracy: 8, tone: 8, speed: 8 } }, weights), null)
    assert.equal(determineWinner(["a", "b"], { a: { accuracy: 8, tone: 8, speed: 8 }, b: emptyScore() }, weights), null)
    assert.equal(calculateWeightedScore({ accuracy: 8, tone: 8 }, weights), null)
  })

  it("formats weighted scores and detects equal weights cleanly", () => {
    assert.equal(formatWeightedScore(8), "8")
    assert.equal(formatWeightedScore(7.5), "7.5")
    assert.equal(formatWeightedScore(22 / 3), "7.33")
    assert.equal(formatWeightedScore(-0), "0")
    assert.equal(areEqualWeights({ accuracy: 1, tone: 1, speed: 1 }), true)
    assert.equal(areEqualWeights({ accuracy: 2, tone: 2, speed: 2 }), true)
    assert.equal(areEqualWeights({ accuracy: 2, tone: 1, speed: 1 }), false)
  })

  it("parses decimal weight drafts without rejecting intermediate trailing dots or zeros", () => {
    const trailingDot = parseScoreWeightDrafts({ accuracy: "1.", tone: "0.50", speed: "0" })
    assert.equal(trailingDot.valid, true)
    if (trailingDot.valid) {
      assert.deepEqual(trailingDot.weights, { accuracy: 1, tone: 0.5, speed: 0 })
    }
    assert.equal(parseScoreWeightDrafts({ accuracy: "", tone: "1", speed: "1" }).valid, false)
    assert.equal(parseScoreWeightDrafts({ accuracy: "-1", tone: "1", speed: "1" }).valid, false)
    assert.equal(parseScoreWeightDrafts({ accuracy: "0", tone: "0", speed: "0" }).valid, false)
    assert.equal(parseScoreWeightDrafts({ accuracy: "abc", tone: "1", speed: "1" }).valid, false)
    assert.equal(parseScoreWeightDrafts({ accuracy: "0xff", tone: "1", speed: "1" }).valid, false)
  })

  it("retains modelLabels and other fields when sanitizing stored run weights", () => {
    const runWithInvalidWeights = {
      id: "run-1",
      createdAt: "2026-12-27T01:00:00.000Z",
      prompt: "Compare models",
      selectedModels: ["m1", "m2"] as [string, string],
      responses: { m1: "a", m2: "b" },
      scores: {},
      modelLabels: { m1: "Model One", m2: "Model Two" },
      weights: { accuracy: 0, tone: 0, speed: 0 },
      durationMs: 1000,
    }
    const sanitized = sanitizeSavedRunWeights(runWithInvalidWeights)
    assert.equal("weights" in sanitized, false)
    assert.deepEqual(sanitized.modelLabels, { m1: "Model One", m2: "Model Two" })

    const runWithValidWeights = {
      ...runWithInvalidWeights,
      weights: { accuracy: 2, tone: 1, speed: 0 },
    }
    const preserved = sanitizeSavedRunWeights(runWithValidWeights)
    assert.deepEqual(preserved.weights, { accuracy: 2, tone: 1, speed: 0 })
    assert.deepEqual(preserved.modelLabels, { m1: "Model One", m2: "Model Two" })
  })
})

describe("benchmark contract lifecycle", () => {
  it("allows valid pending and running transitions", () => {
    assert.equal(canTransitionBenchmarkRunStatus("pending", "running"), true)
    assert.equal(canTransitionBenchmarkRunStatus("pending", "cancelled"), true)
    assert.equal(canTransitionBenchmarkRunStatus("running", "completed"), true)
    assert.equal(canTransitionBenchmarkRunStatus("running", "failed"), true)
    assert.equal(canTransitionBenchmarkRunStatus("running", "cancelled"), true)
  })

  it("rejects invalid and terminal transitions", () => {
    assert.equal(canTransitionBenchmarkRunStatus("pending", "completed"), false)
    assert.equal(canTransitionBenchmarkRunStatus("completed", "running"), false)
    assert.equal(canTransitionBenchmarkRunStatus("failed", "completed"), false)
    assert.equal(canTransitionBenchmarkRunStatus("cancelled", "running"), false)
  })
})

describe("provider errors", () => {
  it("maps authentication, permission, rate-limit and service failures", () => {
    assert.match(providerErrorMessage(401), /authentication failed/)
    assert.match(providerErrorMessage(403), /denied/)
    assert.match(providerErrorMessage(429), /rate limit/i)
    assert.match(providerErrorMessage(503), /temporarily unavailable/)
  })

  it("does not copy provider response text into the message", () => {
    const message = providerErrorMessage(404, "Model not found. token=hf_private_value")
    assert.match(message, /model is not currently available/)
    assert.equal(message.includes("hf_private_value"), false)
  })

  it("provides a safe network failure message", () => {
    assert.match(providerNetworkErrorMessage(), /Could not reach/)
  })
})

describe("model catalog", () => {
  it("does not expose retired models as selectable models", () => {
    assert.equal(AVAILABLE_MODELS.some((model) => model.id.startsWith("gh-")), false)
    assert.equal(RETIRED_MODELS.some((model) => model.id.startsWith("gh-")), true)
  })
})


describe("Hugging Face model discovery", () => {
  it("keeps live text chat models and sorts newer entries first", () => {
    const catalog = parseHuggingFaceModelCatalog({
      data: [
        {
          id: "org/older-chat",
          created: 10,
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
          providers: [
            { provider: "provider-b", status: "live", context_length: 1000, throughput: 22 },
            { provider: "provider-a", status: "live", context_length: 2000, throughput: 18 },
            { provider: "offline", status: "error", context_length: 9000 },
          ],
        },
        {
          id: "org/newer-chat",
          created: 20,
          providers: [{ provider: "provider-c", status: "live", first_token_latency_ms: 300 }],
        },
        {
          id: "org/image-only",
          created: 30,
          architecture: { input_modalities: ["image"], output_modalities: ["image"] },
          providers: [{ provider: "provider-d", status: "live" }],
        },
        {
          id: "org/offline",
          providers: [{ provider: "provider-e", status: "error" }],
        },
      ],
    })

    assert.equal(catalog.length, 2)
    assert.equal(catalog[0].id, "hf-org/newer-chat")
    assert.equal(catalog[1].id, "hf-org/older-chat")
    assert.deepEqual(catalog[1].providers, ["provider-a", "provider-b"])
    assert.equal(catalog[1].providerCount, 2)
    assert.equal(catalog[1].contextLength, 2000)
    assert.equal(catalog[1].throughput, 22)
  })

  it("rejects malformed catalogue payloads", () => {
    assert.throws(() => parseHuggingFaceModelCatalog({ models: [] }), /unrecognized model catalogue/)
    assert.deepEqual(parseHuggingFaceModelCatalog({ data: [] }), [])
  })

  it("uses current hosted models as the default comparison pair", () => {
    assert.ok(DEFAULT_PAIR.every((id) => id.startsWith("hf-")))
    assert.ok(DEFAULT_PAIR.every((id) => HF_MODELS.some((model) => model.id === id)))
    assert.equal(AVAILABLE_MODELS.some((model) => model.id === "gpt-4o" || model.id === "claude-sonnet"), false)
  })
})

describe("open benchmark directory", () => {
  it("contains source-linked suites with licence and runner metadata", () => {
    assert.ok(LATEST_BENCHMARKS.length >= 20)
    assert.ok(LATEST_BENCHMARKS.every((item) => item.href.startsWith("https://") && item.license.length > 0 && item.executionMode.length > 0))
  })

  it("excludes LiveBench and proprietary benchmark indexes", () => {
    assert.equal(LATEST_BENCHMARKS.some((item) => /livebench|artificial analysis/i.test(item.name + " " + item.source)), false)
  })

  it("distinguishes code-runner and agent-environment suites", () => {
    assert.ok(LATEST_BENCHMARKS.some((item) => item.executionMode === "Code execution harness"))
    assert.ok(LATEST_BENCHMARKS.some((item) => item.executionMode === "Agent environment"))
  })
})

describe("run export and import validation", () => {
  const sampleModels = [
    { id: "Llama-3.2-1B-Instruct-q4f16_1-MLC", label: "Llama 3.2 1B", size: "~879 MB", description: "Compact model" },
    { id: "SmolLM2-360M-Instruct-q4f16_1-MLC", label: "SmolLM2 360M", size: "~872 MB", description: "Lightweight model" },
  ]

  const sampleScores = {
    "Llama-3.2-1B-Instruct-q4f16_1-MLC": { accuracy: 9, tone: 8, speed: 7 },
    "SmolLM2-360M-Instruct-q4f16_1-MLC": { accuracy: 7, tone: 7, speed: 9 },
  }

  const sampleResponses = {
    "Llama-3.2-1B-Instruct-q4f16_1-MLC": "Concurrency structures multiple tasks; parallelism executes them simultaneously.",
    "SmolLM2-360M-Instruct-q4f16_1-MLC": "Concurrency interleaves work while parallelism runs tasks at the same time.",
  }

  it("exports versioned runs and round-trips them cleanly", () => {
    const payload = createRunExportPayload({
      prompt: "Explain concurrency vs parallelism.",
      models: sampleModels,
      responses: sampleResponses,
      scores: sampleScores,
      createdAt: "2026-12-27T01:00:00.000Z",
      exportedAt: "2026-12-27T01:05:00.000Z",
      durationMs: 3250,
    })

    assert.equal(payload.schemaVersion, RUN_EXPORT_SCHEMA_VERSION)
    assert.equal(payload.winner, "Llama-3.2-1B-Instruct-q4f16_1-MLC")

    const imported = parseImportedRun(JSON.stringify(payload), {
      idFactory: () => "imported-run-1",
      now: () => "2026-12-27T02:00:00.000Z",
    })
    assert.equal(imported.ok, true)
    if (imported.ok) {
      assert.equal(imported.sourceFormat, "v1")
      assert.equal(imported.winner, "Llama-3.2-1B-Instruct-q4f16_1-MLC")
      assert.equal(imported.run.id, "imported-run-1")
      assert.equal(imported.run.createdAt, "2026-12-27T01:00:00.000Z")
      assert.equal(imported.run.importedAt, "2026-12-27T02:00:00.000Z")
      assert.equal(imported.run.durationMs, 3250)
      assert.deepEqual(imported.run.selectedModels, [sampleModels[0].id, sampleModels[1].id])
      assert.deepEqual(imported.run.responses, sampleResponses)
      assert.deepEqual(imported.run.scores, sampleScores)
      assert.deepEqual(imported.run.modelLabels, {
        [sampleModels[0].id]: "Llama 3.2 1B",
        [sampleModels[1].id]: "SmolLM2 360M",
      })
    }
  })

  it("round-trips custom weights that reverse the equal-weight winner", () => {
    const weights = { accuracy: 1, tone: 1, speed: 5 }
    const payload = createRunExportPayload({ prompt: "Test", models: sampleModels, responses: sampleResponses, scores: sampleScores, weights })
    assert.equal(determineWinner(sampleModels.map(model => model.id), sampleScores), sampleModels[0].id)
    assert.equal(payload.winner, sampleModels[1].id)
    assert.equal(payload.models[0].weightedScore, (9 + 8 + 5 * 7) / 7)
    assert.deepEqual(payload.scoreRange, SCORE_RANGE)
    for (const schemaVersion of [1, undefined]) {
      const result = parseImportedRun(JSON.stringify({ ...payload, schemaVersion }))
      assert.ok(result.ok)
      assert.deepEqual(result.run.weights, weights)
      assert.equal(result.winner, payload.winner)
    }
  })

  it("restores zero-weight exclusions even with incomplete scores", () => {
    const weights = { accuracy: 0, tone: 0, speed: 0.25 }
    const scores = {
      [sampleModels[0].id]: { accuracy: null, tone: null, speed: 0 },
      [sampleModels[1].id]: { accuracy: null, tone: null, speed: 9 },
    }
    const payload = createRunExportPayload({ prompt: "Test", models: sampleModels, responses: sampleResponses, scores, weights })
    const result = parseImportedRun(JSON.stringify(payload))
    assert.ok(result.ok)
    assert.deepEqual(result.run.weights, weights)
    assert.equal(result.winner, sampleModels[1].id)
    assert.equal(payload.models[0].weightedScore, 0)
    assert.equal(payload.models[1].weightedScore, 9)
  })

  it("rejects malformed weights or contradictory winners without changing history", () => {
    const payload = createRunExportPayload({ prompt: "Test", models: sampleModels, responses: sampleResponses, scores: sampleScores })
    const history: SavedRun[] = []
    for (const weights of [null, [], { speed: -1 }, { accuracy: "1" }, { unknown: 2 }, { accuracy: 0, tone: 0, speed: 0 }]) {
      const result = applyImportedRunToHistory(JSON.stringify({ ...payload, weights }), history)
      assert.equal(result.ok, false)
      assert.equal(result.history, history)
    }
    for (const winner of [null, "tie", sampleModels[1].id]) {
      assert.equal(parseImportedRun(JSON.stringify({ ...payload, winner })).ok, false)
    }
  })

  it("accepts existing unversioned legacy exports", () => {
    const legacyPayload = {
      exportedAt: "2026-11-24T12:30:00.000Z",
      prompt: "Summarize WebGPU advantages.",
      models: [
        { ...sampleModels[0], response: "Direct GPU access in the browser.", score: { accuracy: 8, tone: 8, speed: 8 } },
        { ...sampleModels[1], response: "Runs models on-device.", score: null },
      ],
      winner: null,
    }

    const imported = parseImportedRun(JSON.stringify(legacyPayload), {
      idFactory: () => "legacy-import",
      now: () => "2026-12-27T02:00:00.000Z",
    })
    assert.equal(imported.ok, true)
    if (imported.ok) {
      assert.equal(imported.sourceFormat, "legacy-unversioned")
      assert.deepEqual(resolveScoreWeights(imported.run.weights), DEFAULT_SCORE_WEIGHTS)
      assert.equal(imported.winner, null)
      assert.equal(imported.run.createdAt, "2026-11-24T12:30:00.000Z")
      assert.equal(imported.run.durationMs, 0)
      assert.deepEqual(imported.run.scores, {
        [sampleModels[0].id]: { accuracy: 8, tone: 8, speed: 8 },
      })
    }
  })

  it("rejects malformed JSON and invalid top-level or model shapes", () => {
    const badPayloads = [
      "",
      "   ",
      "{not-valid-json",
      "[]",
      "\"string-payload\"",
      "null",
      JSON.stringify({ exportedAt: "2026-12-27T01:00:00.000Z", prompt: "   ", models: [], winner: null }),
      JSON.stringify({ exportedAt: "2026-12-27T01:00:00.000Z", prompt: "Valid", models: [sampleModels[0]], winner: null }),
      JSON.stringify({
        exportedAt: "2026-12-27T01:00:00.000Z",
        prompt: "Valid",
        models: [
          { ...sampleModels[0], response: "a", score: null },
          { ...sampleModels[0], response: "b", score: null },
        ],
        winner: null,
      }),
      JSON.stringify({
        exportedAt: "2026-12-27T01:00:00.000Z",
        prompt: "Valid",
        models: [
          { id: "__proto__", label: "Bad", response: "a", score: null },
          { ...sampleModels[1], response: "b", score: null },
        ],
        winner: null,
      }),
      JSON.stringify({
        exportedAt: "2026-12-27T01:00:00.000Z",
        prompt: "Valid",
        models: [
          { id: "m1", label: "Model 1", response: 123, score: null },
          { ...sampleModels[1], response: "b", score: null },
        ],
        winner: null,
      }),
    ]
    for (const payload of badPayloads) {
      const result = parseImportedRun(payload)
      assert.equal(result.ok, false)
    }
  })

  it("rejects oversized payloads before or during parsing", () => {
    assert.equal(validateImportFileSize(0).ok, false)
    assert.equal(validateImportFileSize(-5).ok, false)
    assert.equal(validateImportFileSize(MAX_IMPORT_BYTES + 1).ok, false)
    assert.equal(validateImportFileSize(1024).ok, true)

    const oversizedPayload = JSON.stringify({
      schemaVersion: 1,
      exportedAt: "2026-12-27T01:00:00.000Z",
      prompt: "Oversized test",
      models: [
        { ...sampleModels[0], response: "x".repeat(MAX_IMPORT_BYTES + 64), score: null },
        { ...sampleModels[1], response: "ok", score: null },
      ],
      winner: null,
    })
    const result = parseImportedRun(oversizedPayload)
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, /size limit/i)

    const declaredOversized = parseImportedRun("{}", { byteLength: MAX_IMPORT_BYTES + 10 })
    assert.equal(declaredOversized.ok, false)
    if (!declaredOversized.ok) assert.match(declaredOversized.error, /size limit/i)
  })

  it("rejects missing or invalid timestamps and duration values", () => {
    const base = {
      schemaVersion: 1,
      prompt: "Timestamp check",
      models: [
        { ...sampleModels[0], response: "a", score: null },
        { ...sampleModels[1], response: "b", score: null },
      ],
      winner: null,
    }
    const cases = [
      { ...base },
      { ...base, exportedAt: "not-a-timestamp" },
      { ...base, exportedAt: "2026-12-27" },
      { ...base, exportedAt: "2026-02-30T10:00:00.000Z" },
      { ...base, exportedAt: "2026-12-27T01:00:00.000Z", createdAt: "invalid" },
      { ...base, exportedAt: "2026-12-27T01:00:00.000Z", durationMs: -10 },
      { ...base, exportedAt: "2026-12-27T01:00:00.000Z", durationMs: "10" },
      { ...base, exportedAt: "2026-12-27T01:00:00.000Z", initializationDurationMs: -10 },
      { ...base, exportedAt: "2026-12-27T01:00:00.000Z", initializationDurationMs: "10" },
      { ...base, exportedAt: "2026-12-27T01:00:00.000Z", initializationDurationMs: null },
    ]
    for (const candidate of cases) {
      const result = parseImportedRun(JSON.stringify(candidate))
      assert.equal(result.ok, false)
    }
  })

  it("exports and imports generation and initialization durations separately, with legacy fallback", () => {
    const payload = createRunExportPayload({
      prompt: "Timing export",
      models: sampleModels,
      responses: sampleResponses,
      scores: sampleScores,
      createdAt: "2026-12-27T01:00:00.000Z",
      exportedAt: "2026-12-27T02:00:00.000Z",
      durationMs: 4250,
      initializationDurationMs: 9000,
    })
    assert.equal(payload.durationMs, 4250)
    assert.equal(payload.initializationDurationMs, 9000)

    const imported = parseImportedRun(JSON.stringify(payload), { idFactory: () => "imported-timing" })
    assert.equal(imported.ok, true)
    if (imported.ok) {
      assert.equal(imported.run.durationMs, 4250)
      assert.equal(imported.run.initializationDurationMs, 9000)
    }

    const legacyPayload = { ...payload }
    delete legacyPayload.initializationDurationMs
    const legacy = parseImportedRun(JSON.stringify(legacyPayload), { idFactory: () => "imported-legacy" })
    assert.equal(legacy.ok, true)
    if (legacy.ok) {
      assert.equal(legacy.run.durationMs, 4250)
      assert.equal("initializationDurationMs" in legacy.run, false)
    }

    const exportedLegacy = createRunExportPayload({
      prompt: "Legacy timing",
      models: sampleModels,
      responses: sampleResponses,
      scores: sampleScores,
      durationMs: 1000,
    })
    assert.equal(exportedLegacy.durationMs, 1000)
    assert.equal("initializationDurationMs" in exportedLegacy, false)
  })

  it("rejects invalid score fields and invalid winners while accepting zero and partial null scores", () => {
    const makePayload = (scoreA: unknown, winner: unknown = null) =>
      JSON.stringify({
        schemaVersion: 1,
        exportedAt: "2026-12-27T01:00:00.000Z",
        prompt: "Score validation",
        models: [
          { ...sampleModels[0], response: "a", score: scoreA },
          { ...sampleModels[1], response: "b", score: { accuracy: 5, tone: 5, speed: 5 } },
        ],
        winner,
      })

    const invalidScores = [
      { accuracy: 11, tone: 5, speed: 5 },
      { accuracy: -1, tone: 5, speed: 5 },
      { accuracy: "8", tone: 5, speed: 5 },
      { accuracy: 8, tone: 5 },
      { accuracy: 8, tone: 5, speed: 5, extra: 1 },
      "bad-score",
      [8, 8, 8],
    ]
    for (const invalidScore of invalidScores) {
      assert.equal(parseImportedRun(makePayload(invalidScore)).ok, false)
    }

    assert.equal(parseImportedRun(makePayload({ accuracy: 5, tone: 5, speed: 5 }, "unknown-model")).ok, false)
    assert.equal(parseImportedRun(makePayload({ accuracy: 5, tone: null, speed: 5 }, sampleModels[0].id)).ok, false)

    const validPartialNull = parseImportedRun(makePayload({ accuracy: 0, tone: null, speed: 10 }, null))
    assert.equal(validPartialNull.ok, true)
    const validZeroScores = parseImportedRun(makePayload({ accuracy: 0, tone: 0, speed: 0 }, sampleModels[1].id))
    assert.equal(validZeroScores.ok, true)
    if (validZeroScores.ok) assert.equal(validZeroScores.winner, sampleModels[1].id)
  })

  it("rejects unsupported schema versions", () => {
    const unsupportedVersions: unknown[] = [0, 2, 1.5, "1", null, {}]
    for (const schemaVersion of unsupportedVersions) {
      const payload = JSON.stringify({
        schemaVersion,
        exportedAt: "2026-12-27T01:00:00.000Z",
        prompt: "Version check",
        models: [
          { ...sampleModels[0], response: "a", score: null },
          { ...sampleModels[1], response: "b", score: null },
        ],
        winner: null,
      })
      const result = parseImportedRun(payload)
      assert.equal(result.ok, false)
      if (!result.ok) assert.match(result.error, /schema version/i)
    }
  })

  it("leaves existing history unchanged when an import fails and prepends on success", () => {
    const existing: SavedRun[] = [
      {
        id: "existing-1",
        createdAt: "2026-12-26T10:00:00.000Z",
        prompt: "Existing local run",
        selectedModels: [sampleModels[0].id, sampleModels[1].id],
        responses: sampleResponses,
        scores: sampleScores,
        durationMs: 1200,
      },
    ]

    const failed = applyImportedRunToHistory("{bad-json", existing)
    assert.equal(failed.ok, false)
    assert.equal(failed.history, existing)
    assert.equal(failed.history.length, 1)

    const validPayload = JSON.stringify(
      createRunExportPayload({
        prompt: "Imported run",
        models: sampleModels,
        responses: sampleResponses,
        scores: sampleScores,
        exportedAt: "2026-12-27T01:10:00.000Z",
      })
    )
    const succeeded = applyImportedRunToHistory(validPayload, existing, {
      idFactory: () => "imported-2",
      now: () => "2026-12-27T02:00:00.000Z",
    })
    assert.equal(succeeded.ok, true)
    if (succeeded.ok) {
      assert.equal(succeeded.history.length, 2)
      assert.equal(succeeded.history[0].id, "imported-2")
      assert.equal(succeeded.history[1].id, "existing-1")
    }
  })
})

describe("run timing phases", () => {
  function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>((done) => { resolve = done })
    return { promise, resolve }
  }

  async function flush() {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  it("measures delayed initialization and response streams without overlapping", async () => {
    let clock = 100
    const timer = createRunTimer(() => clock)
    const initGate = deferred()
    const firstStream = deferred()
    const secondStream = deferred()
    const timeline: string[] = []

    const run = (async () => {
      timer.startInitialization()
      timeline.push("init:start")
      await initGate.promise
      const initMs = timer.finishInitialization()
      timeline.push("init:finish")
      timer.startGeneration()
      timeline.push("generation:start")
      await Promise.all([
        firstStream.promise.then(() => timeline.push("stream:a")),
        secondStream.promise.then(() => timeline.push("stream:b")),
      ])
      const generationMs = timer.finishGeneration()
      timeline.push("generation:finish")
      return { initMs, generationMs }
    })()

    clock = 250
    initGate.resolve()
    await flush()
    assert.equal(timer.initializationDurationMs(), 150)
    assert.equal(timer.generationDurationMs(), 0)

    clock = 400
    firstStream.resolve()
    await flush()
    assert.equal(timer.generationDurationMs(), 0)

    clock = 550
    secondStream.resolve()
    const { initMs, generationMs } = await run
    assert.equal(initMs, 150)
    assert.equal(generationMs, 300)
    assert.equal(timer.initializationDurationMs(), 150)
    assert.equal(initMs + generationMs, 450)
    assert.deepEqual(timeline, [
      "init:start",
      "init:finish",
      "generation:start",
      "stream:a",
      "stream:b",
      "generation:finish",
    ])
  })

  it("records zero initialization time for a warm run and rejects overlapping phases", () => {
    let clock = 800
    const timer = createRunTimer(() => clock)
    timer.startGeneration()
    clock = 950
    assert.equal(timer.finishGeneration(), 150)
    assert.equal(timer.initializationDurationMs(), 0)

    const guarded = createRunTimer(() => clock)
    guarded.startInitialization()
    assert.throws(() => guarded.startGeneration(), /finish before generation/i)
    guarded.finishInitialization()
    guarded.startGeneration()
    assert.throws(() => guarded.startInitialization(), /after generation/i)
  })

  it("formats legacy and new timing labels without hiding setup time", () => {
    assert.equal(formatRunTiming(2500), "2.5s recorded")
    assert.equal(formatRunTiming(2500, 0), "2.5s generation")
    assert.equal(formatRunTiming(2500, 11000), "2.5s generation · 11.0s model setup")
    assert.equal(formatRunTiming(Number.NaN, 11000), "0.0s generation · 11.0s model setup")
  })
})
