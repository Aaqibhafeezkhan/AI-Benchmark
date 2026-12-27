import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createSeededRandom, RESPONSE_TEMPLATES, streamResponse } from "./mock-engine"
import { parseSSEChunks, type StreamChunkEvent } from "./stream-parser"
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
import { canTransitionBenchmarkRunStatus } from "./benchmark-contracts"
import { providerErrorMessage, providerNetworkErrorMessage } from "./provider-errors"
import { AVAILABLE_MODELS, RETIRED_MODELS, DEFAULT_PAIR, HF_MODELS } from "./models"
import { parseHuggingFaceModelCatalog } from "./hf-catalog"
import { LATEST_BENCHMARKS } from "./benchmarks"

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
