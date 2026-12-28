import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  createComparisonRunner,
  type CompareEngine,
  type CompareEngineChunk,
  type CompareEngineRequest,
  type ComparisonEvent,
} from "./compare-run"
import type { ScoreWeights } from "./types"

const weights: ScoreWeights = { accuracy: 40, tone: 30, speed: 30 }

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return
    await flush()
  }
  assert.fail("condition was not met")
}

function chunk(content: string): CompareEngineChunk {
  return { choices: [{ delta: { content } }] }
}

type QueueItem = { content: string } | { done: true } | { error: Error }

type ControlledStream = {
  stream: AsyncIterable<CompareEngineChunk>
  push: (content: string) => void
  end: () => void
  fail: (error: Error) => void
}

function createControlledStream(): ControlledStream {
  const queue: QueueItem[] = []
  const waiters: Array<(item: QueueItem) => void> = []
  const send = (item: QueueItem) => {
    const waiter = waiters.shift()
    if (waiter) waiter(item)
    else queue.push(item)
  }
  const stream: AsyncIterable<CompareEngineChunk> = {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<CompareEngineChunk>> {
          const item = queue.length > 0 ? (queue.shift() as QueueItem) : await new Promise<QueueItem>((resolve) => waiters.push(resolve))
          if ("error" in item) throw item.error
          if ("done" in item) return { done: true, value: undefined }
          return { done: false, value: chunk(item.content) }
        },
      }
    },
  }
  return {
    stream,
    push: (content) => send({ content }),
    end: () => send({ done: true }),
    fail: (error) => send({ error }),
  }
}

type FakeEngine = {
  engine: CompareEngine
  state: { unloads: number; interrupts: number; requests: CompareEngineRequest[] }
}

function createFakeEngine(options: {
  createStream: (request: CompareEngineRequest) => AsyncIterable<CompareEngineChunk>
  onInterrupt?: () => void
}): FakeEngine {
  const state = { unloads: 0, interrupts: 0, requests: [] as CompareEngineRequest[] }
  const engine: CompareEngine = {
    unload: async () => {
      state.unloads += 1
    },
    interruptGenerate: () => {
      state.interrupts += 1
      options.onInterrupt?.()
    },
    chat: {
      completions: {
        create: async (request) => {
          state.requests.push(request)
          return options.createStream(request)
        },
      },
    },
  }
  return { engine, state }
}

describe("comparison cancellation", () => {
  it("cancels both model generations, drops late chunks and never saves the cancelled run", async () => {
    const events: ComparisonEvent[] = []
    const streams: Record<string, ControlledStream> = {}
    const fake = createFakeEngine({
      createStream: (request) => {
        const controlled = createControlledStream()
        streams[request.model] = controlled
        return controlled.stream
      },
      onInterrupt: () => {
        streams["model-a"]?.push(" LATE")
        streams["model-a"]?.end()
        streams["model-b"]?.push(" late")
        streams["model-b"]?.end()
      },
    })
    const runner = createComparisonRunner({
      createEngine: async () => fake.engine,
      emit: (event) => events.push(event),
      createId: () => "run-cancelled",
      now: () => 1700000000000,
    })
    const completion = runner.start({ models: ["model-a", "model-b"], prompt: "Compare", weights })
    await waitFor(() => Boolean(streams["model-a"] && streams["model-b"]))
    assert.equal(runner.isActive(), true)
    assert.ok(events.some((event) => event.type === "stage" && event.stage === "generating"))
    streams["model-a"].push("Alpha ")
    streams["model-b"].push("Beta ")
    await waitFor(() => events.some((event) => event.type === "response" && event.modelId === "model-a" && event.content === "Alpha "))
    await waitFor(() => events.some((event) => event.type === "response" && event.modelId === "model-b" && event.content === "Beta "))

    assert.equal(runner.cancel(), true)
    assert.deepEqual(events[events.length - 1], { type: "stage", stage: "cancelled" })
    assert.equal(runner.isActive(), false)
    assert.equal(runner.cancel(), false)

    const outcome = await completion
    assert.equal(outcome.status, "cancelled")
    assert.equal(outcome.run, null)
    assert.deepEqual(outcome.responses, { "model-a": "Alpha ", "model-b": "Beta " })
    assert.equal(fake.state.interrupts, 1)
    assert.equal(fake.state.unloads, 0)
    assert.equal(events.filter((event) => event.type === "completed").length, 0)
    assert.equal(events.filter((event) => event.type === "error").length, 0)
    assert.equal(events.filter((event) => event.type === "stage" && event.stage === "cancelled").length, 1)
    assert.equal(events.some((event) => event.type === "stage" && (event.stage === "completed" || event.stage === "failed")), false)
    const responseTexts = events.filter((event) => event.type === "response").map((event) => (event.type === "response" ? event.content : ""))
    assert.deepEqual(responseTexts, ["Alpha ", "Beta "])
  })

  it("cancels during initialization and ignores the engine that finishes loading later", async () => {
    const events: ComparisonEvent[] = []
    const firstGate = deferred<CompareEngine>()
    const secondGate = deferred<CompareEngine>()
    const lateEngine = createFakeEngine({ createStream: () => createControlledStream().stream })
    const secondEngine = createFakeEngine({ createStream: () => createControlledStream().stream })
    let createCalls = 0
    const runner = createComparisonRunner({
      createEngine: (_models, onProgress) => {
        createCalls += 1
        if (createCalls === 1) {
          onProgress("Downloading model weights 10%")
          return firstGate.promise
        }
        return secondGate.promise
      },
      emit: (event) => events.push(event),
      createId: () => "run-" + createCalls,
      now: () => 1700000000000,
    })

    const firstRun = runner.start({ models: ["model-a", "model-b"], prompt: "First", weights })
    await flush()
    assert.ok(events.some((event) => event.type === "stage" && event.stage === "initializing"))
    assert.equal(events.filter((event) => event.type === "progress" && event.message === "Downloading model weights 10%").length, 2)
    assert.equal(runner.cancel(), true)
    assert.deepEqual(events[events.length - 1], { type: "stage", stage: "cancelled" })
    assert.equal(runner.isActive(), false)

    const secondRun = runner.start({ models: ["model-a", "model-b"], prompt: "Second", weights })
    await flush()
    assert.equal(runner.isActive(), true)
    firstGate.resolve(lateEngine.engine)
    const firstOutcome = await firstRun
    await flush()
    assert.equal(firstOutcome.status, "cancelled")
    assert.equal(firstOutcome.run, null)
    assert.equal(lateEngine.state.unloads, 1)
    assert.equal(lateEngine.state.requests.length, 0)
    assert.equal(runner.isActive(), true)
    assert.equal(events.filter((event) => event.type === "stage" && event.stage === "cancelled").length, 1)
    assert.equal(events.some((event) => event.type === "completed" || event.type === "error"), false)

    assert.equal(runner.cancel(), true)
    secondGate.resolve(secondEngine.engine)
    const secondOutcome = await secondRun
    assert.equal(secondOutcome.status, "cancelled")
    assert.equal(secondEngine.state.unloads, 1)
    assert.equal(secondEngine.state.requests.length, 0)
    assert.equal(runner.isActive(), false)
  })

  it("keeps a finished model response when the other model is cancelled afterwards", async () => {
    const events: ComparisonEvent[] = []
    const streams: Record<string, ControlledStream> = {}
    const fake = createFakeEngine({
      createStream: (request) => {
        const controlled = createControlledStream()
        streams[request.model] = controlled
        return controlled.stream
      },
      onInterrupt: () => {
        streams["model-b"]?.push("LATE")
        streams["model-b"]?.end()
      },
    })
    const runner = createComparisonRunner({
      createEngine: async () => fake.engine,
      emit: (event) => events.push(event),
      createId: () => "run-partial",
      now: () => 1700000000000,
    })
    const completion = runner.start({ models: ["model-a", "model-b"], prompt: "Compare", weights })
    await waitFor(() => Boolean(streams["model-a"] && streams["model-b"]))
    streams["model-a"].push("Complete answer")
    streams["model-a"].end()
    streams["model-b"].push("Partial")
    await waitFor(() => events.some((event) => event.type === "response" && event.modelId === "model-a" && event.content === "Complete answer"))
    await waitFor(() => events.some((event) => event.type === "response" && event.modelId === "model-b" && event.content === "Partial"))

    assert.equal(runner.cancel(), true)
    const outcome = await completion
    assert.equal(outcome.status, "cancelled")
    assert.equal(outcome.run, null)
    assert.deepEqual(outcome.responses, { "model-a": "Complete answer", "model-b": "Partial" })
    assert.equal(fake.state.requests.length, 2)
    assert.deepEqual(fake.state.requests.map((request) => request.model).sort(), ["model-a", "model-b"])
    const lastResponses: Record<string, string> = {}
    for (const event of events) {
      if (event.type === "response") lastResponses[event.modelId] = event.content
    }
    assert.deepEqual(lastResponses, { "model-a": "Complete answer", "model-b": "Partial" })
    assert.equal(events.filter((event) => event.type === "completed").length, 0)
    assert.equal(events.filter((event) => event.type === "error").length, 0)
  })

  it("completes normally, reuses the cached engine for the same pair and unloads it when the pair changes", async () => {
    const events: ComparisonEvent[] = []
    const engines: FakeEngine[] = []
    let createCalls = 0
    const runner = createComparisonRunner({
      createEngine: async (_models, onProgress) => {
        createCalls += 1
        onProgress("Loading pair " + createCalls)
        const fake = createFakeEngine({
          createStream: (request) =>
            (async function* () {
              yield chunk("Answer from " + request.model)
            })(),
        })
        engines.push(fake)
        return fake.engine
      },
      emit: (event) => events.push(event),
      createId: () => "run-" + createCalls,
      now: () => 1700000000000,
    })

    const first = await runner.start({ models: ["model-a", "model-b"], prompt: "First", weights: { accuracy: 50, tone: 25, speed: 25 } })
    assert.equal(first.status, "completed")
    assert.equal(createCalls, 1)
    assert.equal(first.run?.id, "run-1")
    assert.equal(first.run?.prompt, "First")
    assert.deepEqual(first.run?.selectedModels, ["model-a", "model-b"])
    assert.deepEqual(first.run?.weights, { accuracy: 50, tone: 25, speed: 25 })
    assert.deepEqual(first.responses, { "model-a": "Answer from model-a", "model-b": "Answer from model-b" })
    assert.equal(first.run?.createdAt, new Date(1700000000000).toISOString())
    const completed = events.filter((event) => event.type === "completed")
    assert.equal(completed.length, 1)
    const lastEvent = events[events.length - 1]
    assert.equal(lastEvent.type, "stage")
    assert.equal(lastEvent.type === "stage" ? lastEvent.stage : "", "completed")
    assert.equal(events.filter((event) => event.type === "progress" && event.message === "Loading pair 1").length, 2)
    assert.equal(runner.isActive(), false)
    assert.equal(runner.cancel(), false)

    const second = await runner.start({ models: ["model-a", "model-b"], prompt: "Second", weights })
    assert.equal(second.status, "completed")
    assert.equal(createCalls, 1)
    assert.equal(engines[0].state.unloads, 0)
    assert.equal(engines[0].state.requests.length, 4)

    const third = await runner.start({ models: ["model-c", "model-d"], prompt: "Third", weights })
    assert.equal(third.status, "completed")
    assert.equal(createCalls, 2)
    assert.equal(engines[0].state.unloads, 1)
    assert.equal(engines[1].state.unloads, 0)
    assert.equal(engines[1].state.requests.length, 2)
  })

  it("reports a model generation failure without cancelling the other model", async () => {
    const events: ComparisonEvent[] = []
    const fake = createFakeEngine({
      createStream: (request) =>
        request.model === "model-a"
          ? (async function* () {
              throw new Error("GPU device lost")
            })()
          : (async function* () {
              yield chunk("Still here")
            })(),
    })
    const runner = createComparisonRunner({
      createEngine: async () => fake.engine,
      emit: (event) => events.push(event),
      createId: () => "run-failed-model",
      now: () => 1700000000000,
    })
    const outcome = await runner.start({ models: ["model-a", "model-b"], prompt: "Compare", weights })
    assert.equal(outcome.status, "completed")
    assert.equal(outcome.responses["model-b"], "Still here")
    assert.equal(outcome.responses["model-a"], undefined)
    assert.equal(events.filter((event) => event.type === "completed").length, 1)
    assert.equal(eventMessage(events), "GPU device lost")
    assert.equal(events.filter((event) => event.type === "error").length, 1)
  })

  it("reports an initialization failure and clears the active run", async () => {
    const events: ComparisonEvent[] = []
    const runner = createComparisonRunner({
      createEngine: async () => {
        throw new Error("WebGPU adapter lost")
      },
      emit: (event) => events.push(event),
    })
    const outcome = await runner.start({ models: ["model-a", "model-b"], prompt: "Compare", weights })
    assert.equal(outcome.status, "failed")
    assert.equal(outcome.run, null)
    assert.equal(runner.isActive(), false)
    assert.equal(runner.cancel(), false)
    assert.equal(eventMessage(events), "WebGPU adapter lost")
    assert.deepEqual(events.filter((event) => event.type === "stage").map((event) => (event.type === "stage" ? event.stage : "")), ["initializing", "failed"])
    assert.equal(events.filter((event) => event.type === "completed").length, 0)
  })

  it("dispose aborts an active run without emitting a cancellation notice and unloads the engine", async () => {
    const events: ComparisonEvent[] = []
    const streams: Record<string, ControlledStream> = {}
    const fake = createFakeEngine({
      createStream: (request) => {
        const controlled = createControlledStream()
        streams[request.model] = controlled
        return controlled.stream
      },
      onInterrupt: () => {
        streams["model-a"]?.end()
        streams["model-b"]?.end()
      },
    })
    const runner = createComparisonRunner({
      createEngine: async () => fake.engine,
      emit: (event) => events.push(event),
      createId: () => "run-disposed",
    })
    const completion = runner.start({ models: ["model-a", "model-b"], prompt: "Compare", weights })
    await waitFor(() => Boolean(streams["model-a"] && streams["model-b"]))
    streams["model-a"].push("Half")
    await waitFor(() => events.some((event) => event.type === "response"))
    await runner.dispose()
    const outcome = await completion
    assert.equal(outcome.status, "cancelled")
    assert.equal(outcome.run, null)
    assert.equal(outcome.responses["model-a"], "Half")
    assert.equal(fake.state.interrupts, 1)
    assert.equal(fake.state.unloads, 1)
    assert.equal(runner.isActive(), false)
    assert.equal(events.filter((event) => event.type === "stage" && event.stage === "cancelled").length, 0)
    assert.equal(events.filter((event) => event.type === "completed").length, 0)
    const lateRun = await runner.start({ models: ["model-a", "model-b"], prompt: "After dispose", weights })
    assert.equal(lateRun.status, "cancelled")
    assert.equal(fake.state.requests.length, 2)
  })
})

function eventMessage(events: ComparisonEvent[]): string {
  const error = events.find((event) => event.type === "error")
  return error && error.type === "error" ? error.message : ""
}
