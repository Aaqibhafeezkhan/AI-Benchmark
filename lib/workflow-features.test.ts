import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { clearSavedHistory, getVisibleHistory, nextVisibleHistoryCount } from "./history-controls"
import { createCopyFeedbackController, type CopyFeedbackStatus } from "./copy-feedback"
import { readPreferredScoreWeights, SCORE_WEIGHTS_PREFERENCE_KEY, writePreferredScoreWeights } from "./preferences"
import { createRunEnvironment, validateRunEnvironment } from "./run-environment"
import { createPromptSuiteTemplate, executePromptSuite, parsePromptSuite } from "./prompt-suite"
import { compareSavedRuns } from "./saved-run-comparison"
import { createRunExportPayload, parseImportedRun } from "./run-transfer"
import { DEFAULT_SCORE_WEIGHTS } from "./scoring"
import type { SavedRun, ScoreEntry } from "./types"

const scores: Record<string, ScoreEntry> = {
  "model-a": { accuracy: 8, tone: 7, speed: 9 },
  "model-b": { accuracy: 7, tone: 8, speed: 8 },
}

function savedRun(id: string, models: [string, string], overrides: Partial<SavedRun> = {}): SavedRun {
  return {
    id,
    createdAt: "2026-12-30T10:00:00.000Z",
    prompt: "Compare these approaches",
    selectedModels: models,
    responses: { [models[0]]: "First response", [models[1]]: "Second response" },
    scores: {},
    durationMs: 1200,
    ...overrides,
  }
}

describe("saved history controls", () => {
  it("shows the first page for histories containing 0, 10, 11 and 30 entries", () => {
    for (const count of [0, 10, 11, 30]) {
      const history = Array.from({ length: count }, (_, index) => savedRun("run-" + index, ["a", "b"]))
      assert.equal(getVisibleHistory(history, 10).length, Math.min(count, 10))
      assert.equal(nextVisibleHistoryCount(10, count), Math.min(count, 20))
    }
    assert.equal(nextVisibleHistoryCount(20, 30), 30)
    assert.equal(nextVisibleHistoryCount(30, 30), 30)
    assert.equal(getVisibleHistory([], 10).length, 0)
  })

  it("clears only the selected key after confirmation and leaves state unchanged on cancel", () => {
    const calls: string[] = []
    const cancelled = clearSavedHistory({
      key: "ai-benchmark:run-history:v1",
      confirm: () => false,
      removeItem: key => calls.push("remove:" + key),
      onCleared: () => calls.push("memory"),
    })
    assert.equal(cancelled, "cancelled")
    assert.deepEqual(calls, [])

    const cleared = clearSavedHistory({
      key: "ai-benchmark:run-history:v1",
      confirm: () => true,
      removeItem: key => calls.push("remove:" + key),
      onCleared: () => calls.push("memory"),
    })
    assert.equal(cleared, "cleared")
    assert.deepEqual(calls, ["remove:ai-benchmark:run-history:v1", "memory"])
  })

  it("reports storage failure and does not clear in-memory history", () => {
    let cleared = false
    const result = clearSavedHistory({
      key: "ai-benchmark:run-history:v1",
      confirm: () => true,
      removeItem: () => { throw new Error("storage disabled") },
      onCleared: () => { cleared = true },
    })
    assert.equal(result, "failed")
    assert.equal(cleared, false)
  })
})

describe("copy feedback controller", () => {
  it("announces success, cancels a previous timer on retry, and clears on dispose", async () => {
    const statuses: CopyFeedbackStatus[] = []
    const writes: string[] = []
    const timers = new Map<number, () => void>()
    const cancelled: number[] = []
    let nextId = 0
    const controller = createCopyFeedbackController({
      writeText: async text => { writes.push(text) },
      schedule: callback => { const id = ++nextId; timers.set(id, callback); return id },
      cancel: handle => { const id = handle as number; cancelled.push(id); timers.delete(id) },
      onStatus: status => statuses.push(status),
    })
    assert.equal(await controller.copy("private response"), true)
    assert.equal(statuses.at(-1), "copied")
    assert.deepEqual(writes, ["private response"])
    assert.equal(await controller.copy("new response"), true)
    assert.deepEqual(cancelled, [1])
    assert.equal(statuses.at(-1), "copied")
    controller.dispose()
    assert.deepEqual(cancelled, [1, 2])
    assert.equal(timers.size, 0)
    assert.equal(statuses.at(-1), null)
  })

  it("announces a recoverable failure and allows retry without logging response content", async () => {
    const statuses: CopyFeedbackStatus[] = []
    let fail = true
    const timers = new Map<number, () => void>()
    let nextId = 0
    const controller = createCopyFeedbackController({
      writeText: async text => {
        if (fail) throw new Error("clipboard denied")
        assert.equal(text, "retry me")
      },
      schedule: callback => { const id = ++nextId; timers.set(id, callback); return id },
      cancel: handle => { timers.delete(handle as number) },
      onStatus: status => statuses.push(status),
    })
    assert.equal(await controller.copy("sensitive response"), false)
    assert.equal(statuses.at(-1), "error")
    fail = false
    assert.equal(await controller.copy("retry me"), true)
    assert.equal(statuses.at(-1), "copied")
    controller.dispose()
    assert.ok(statuses.includes("error"))
  })
})

describe("persistent scoring preferences", () => {
  it("reads validated weights and falls back to equal weights for malformed or unavailable storage", () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    assert.deepEqual(readPreferredScoreWeights(storage), DEFAULT_SCORE_WEIGHTS)
    assert.equal(writePreferredScoreWeights(storage, { accuracy: 40, tone: 30, speed: 30 }), true)
    assert.deepEqual(readPreferredScoreWeights(storage), { accuracy: 40, tone: 30, speed: 30 })
    values.set(SCORE_WEIGHTS_PREFERENCE_KEY, "{broken")
    assert.deepEqual(readPreferredScoreWeights(storage), DEFAULT_SCORE_WEIGHTS)
    values.set(SCORE_WEIGHTS_PREFERENCE_KEY, JSON.stringify({ accuracy: -1, tone: 1, speed: 1 }))
    assert.deepEqual(readPreferredScoreWeights(storage), DEFAULT_SCORE_WEIGHTS)
    assert.deepEqual(readPreferredScoreWeights(null), DEFAULT_SCORE_WEIGHTS)
  })

  it("refuses to persist invalid weights", () => {
    const writes: string[] = []
    const storage = {
      getItem: () => null,
      setItem: (_key: string, value: string) => writes.push(value),
    }
    assert.equal(writePreferredScoreWeights(storage, { accuracy: 0, tone: 0, speed: 0 }), false)
    assert.equal(writePreferredScoreWeights(storage, { accuracy: 1, tone: 1, speed: 1 }), true)
    assert.equal(writes.length, 1)
  })
})

describe("privacy-conscious run environment metadata", () => {
  it("stores coarse capabilities without device or GPU identifiers", () => {
    assert.deepEqual(createRunEnvironment(true, 2), { webgpuAdapterAvailable: true, logicalCoresBucket: "1-2" })
    assert.deepEqual(createRunEnvironment(false, 4), { webgpuAdapterAvailable: false, logicalCoresBucket: "3-4" })
    assert.equal(createRunEnvironment(true, 8).logicalCoresBucket, "5-8")
    assert.equal(createRunEnvironment(true, 32).logicalCoresBucket, "9+")
    assert.equal(createRunEnvironment(true, undefined).logicalCoresBucket, "unknown")
    assert.equal(validateRunEnvironment({ webgpuAdapterAvailable: true, logicalCoresBucket: "5-8" })?.logicalCoresBucket, "5-8")
    assert.equal(validateRunEnvironment({ webgpuAdapterAvailable: true, logicalCoresBucket: "5-8", gpuName: "GPU" }), null)
  })

  it("exports and imports optional environment metadata while preserving older files", () => {
    const environment = createRunEnvironment(true, 8)
    const payload = createRunExportPayload({
      prompt: "Explain a trade-off",
      models: [{ id: "model-a", label: "Model A" }, { id: "model-b", label: "Model B" }],
      responses: { "model-a": "A", "model-b": "B" },
      scores,
      weights: { accuracy: 1, tone: 1, speed: 1 },
      environment,
      exportedAt: "2026-12-30T10:00:00.000Z",
    })
    assert.deepEqual(payload.environment, environment)
    const imported = parseImportedRun(JSON.stringify(payload), { idFactory: () => "imported", now: () => "2026-12-30T11:00:00.000Z" })
    assert.equal(imported.ok, true)
    if (imported.ok) assert.deepEqual(imported.run.environment, environment)

    const olderPayload = { ...payload }
    delete (olderPayload as { environment?: unknown }).environment
    const olderImport = parseImportedRun(JSON.stringify(olderPayload), { idFactory: () => "older", now: () => "2026-12-30T11:00:00.000Z" })
    assert.equal(olderImport.ok, true)
    if (olderImport.ok) assert.equal(olderImport.run.environment, undefined)
  })
})

describe("bounded prompt suites", () => {
  it("accepts the versioned template and enforces case count, lengths, ids and schema", () => {
    const template = parsePromptSuite(createPromptSuiteTemplate())
    assert.equal(template.ok, true)
    if (template.ok) assert.equal(template.suite.cases.length, 2)
    assert.equal(parsePromptSuite(JSON.stringify({ schemaVersion: 2, cases: [] })).ok, false)
    assert.equal(parsePromptSuite(JSON.stringify({ schemaVersion: 1, cases: [] })).ok, false)
    assert.equal(parsePromptSuite(JSON.stringify({ schemaVersion: 1, cases: Array.from({ length: 51 }, (_, id) => ({ id: "case-" + id, prompt: "x" })) })).ok, false)
    assert.equal(parsePromptSuite(JSON.stringify({ schemaVersion: 1, cases: [{ id: "same", prompt: "one" }, { id: "same", prompt: "two" }] })).ok, false)
    assert.equal(parsePromptSuite(JSON.stringify({ schemaVersion: 1, cases: [{ id: "bad id", prompt: "one" }] })).ok, false)
    assert.equal(parsePromptSuite(JSON.stringify({ schemaVersion: 1, cases: [{ id: "long", prompt: "x".repeat(4001) }] })).ok, false)
    assert.equal(parsePromptSuite("x".repeat(128 * 1024 + 1)).ok, false)
  })

  it("runs sequentially and retains completed cases when a later case is cancelled", async () => {
    const starts: string[] = []
    const published: string[] = []
    let request = 0
    const runner = {
      async start(input: { prompt: string }) {
        starts.push(input.prompt)
        request += 1
        return {
          status: request === 1 ? "completed" as const : "cancelled" as const,
          run: null,
          responses: {},
        }
      },
    }
    const cases = [
      { id: "one", prompt: "First" },
      { id: "two", prompt: "Second" },
      { id: "three", prompt: "Third" },
    ]
    const result = await executePromptSuite(cases, runner, {
      models: ["a", "b"],
      weights: { accuracy: 1, tone: 1, speed: 1 },
    }, {
      onProgress: progress => published.push(progress.map(item => item.status).join(",")),
    })
    assert.deepEqual(starts, ["First", "Second"])
    assert.deepEqual(result.map(item => item.status), ["completed", "cancelled", "not-run"])
    assert.ok(published.includes("running,queued,queued"))
    assert.ok(published.includes("completed,cancelled,not-run"))
  })

  it("marks cases not run when cancellation is requested between runs", async () => {
    let calls = 0
    const runner = {
      async start() {
        calls += 1
        return { status: "completed" as const, run: null, responses: {} }
      },
    }
    const cases = [{ id: "one", prompt: "First" }, { id: "two", prompt: "Second" }]
    const result = await executePromptSuite(cases, runner, {
      models: ["a", "b"],
      weights: { accuracy: 1, tone: 1, speed: 1 },
    }, { shouldStop: () => calls >= 1 })
    assert.equal(calls, 1)
    assert.deepEqual(result.map(item => item.status), ["completed", "not-run"])
  })
})

describe("side-by-side saved run snapshots", () => {
  it("compares different model pairs independently and represents missing scores", () => {
    const first = savedRun("first", ["local-a", "local-b"], {
      modelLabels: { "local-a": "Local A", "local-b": "Local B" },
      scores: { "local-a": { accuracy: 8, tone: 7, speed: 9 } },
    })
    const second = savedRun("second", ["hosted-x", "hosted-y"], {
      modelLabels: { "hosted-x": "Hosted X", "hosted-y": "Hosted Y" },
      scores: { "hosted-y": { accuracy: 6, tone: 7, speed: 5 } },
    })
    const snapshots = compareSavedRuns(first, second)
    assert.deepEqual(snapshots[0].models.map(model => model.id), ["local-a", "local-b"])
    assert.equal(snapshots[0].models[0].label, "Local A")
    assert.equal(snapshots[0].models[1].score, null)
    assert.deepEqual(snapshots[1].models.map(model => model.id), ["hosted-x", "hosted-y"])
    assert.equal(snapshots[1].models[0].score, null)
    assert.deepEqual(snapshots[1].models[1].score, { accuracy: 6, tone: 7, speed: 5 })
    assert.equal(first.scores["local-a"].accuracy, 8)
  })
})
