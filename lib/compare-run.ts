import { createRunTimer } from "./run-timing"
import type { RunEnvironment, SavedRun, ScoreWeights } from "./types"

export type ComparisonStage = "initializing" | "generating" | "completed" | "cancelled" | "failed"

export type CompareEngineChunk = { choices?: Array<{ delta?: { content?: string } }> }

export type CompareEngineStream = AsyncIterable<CompareEngineChunk>

export type CompareEngineRequest = {
  model: string
  messages: Array<{ role: "user"; content: string }>
  stream: true
  temperature: number
  max_tokens: number
}

export type CompareEngine = {
  unload: () => Promise<void> | void
  interruptGenerate?: () => void
  chat: {
    completions: {
      create: (request: CompareEngineRequest) => Promise<CompareEngineStream>
    }
  }
}

export type ComparisonEvent =
  | { type: "stage"; stage: ComparisonStage }
  | { type: "progress"; modelId: string; message: string }
  | { type: "response"; modelId: string; content: string }
  | { type: "completed"; run: SavedRun }
  | { type: "error"; message: string }

export type ComparisonInput = {
  models: [string, string]
  prompt: string
  weights: ScoreWeights
  environment?: RunEnvironment
}

export type ComparisonOutcome = {
  status: "completed" | "cancelled" | "failed"
  run: SavedRun | null
  responses: Record<string, string>
}

export type ComparisonRunnerOptions = {
  createEngine: (modelIds: [string, string], onProgress: (message: string) => void) => Promise<CompareEngine>
  emit: (event: ComparisonEvent) => void
  createId?: (createdAtMs: number) => string
  now?: () => number
}

export type ComparisonRunner = {
  start: (input: ComparisonInput) => Promise<ComparisonOutcome>
  cancel: () => boolean
  isActive: () => boolean
  unload: () => Promise<void>
  hasLoadedEngine: () => boolean
  dispose: () => Promise<void>
}

function defaultCreateId(createdAtMs: number): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "run-" + createdAtMs
}

export function createComparisonRunner(options: ComparisonRunnerOptions): ComparisonRunner {
  const createId = options.createId ?? defaultCreateId
  const now = options.now ?? (() => Date.now())
  let engine: CompareEngine | null = null
  let engineKey = ""
  let active: AbortController | null = null
  let activeTask: Promise<ComparisonOutcome> | null = null
  let unloading = false
  let disposed = false

  function stopGeneration(): void {
    if (engine && typeof engine.interruptGenerate === "function") engine.interruptGenerate()
  }

  function cancel(): boolean {
    const controller = active
    if (!controller) return false
    active = null
    controller.abort()
    stopGeneration()
    options.emit({ type: "stage", stage: "cancelled" })
    return true
  }

  async function unload(): Promise<void> {
    if (disposed || unloading) return
    unloading = true
    try {
      if (active) cancel()
      const pending = activeTask
      if (pending) await pending
      const current = engine
      if (!current) return
      await current.unload()
      if (engine === current) {
        engine = null
        engineKey = ""
      }
    } finally {
      unloading = false
    }
  }

  async function dispose(): Promise<void> {
    if (disposed) return
    disposed = true
    const controller = active
    active = null
    if (controller) {
      controller.abort()
      stopGeneration()
    }
    const pending = activeTask
    if (pending) await pending
    const current = engine
    if (current) {
      await current.unload()
      if (engine === current) {
        engine = null
        engineKey = ""
      }
    }
  }

  async function run(input: ComparisonInput): Promise<ComparisonOutcome> {
    const results: Record<string, string> = {}
    if (disposed || unloading) return { status: "cancelled", run: null, responses: results }
    const controller = new AbortController()
    active = controller
    const { models, prompt, weights } = input
    const createdAtMs = now()
    const timer = createRunTimer()
    const pairKey = models.join("::")
    const signal = controller.signal
    const emit = (event: ComparisonEvent) => {
      if (!signal.aborted) options.emit(event)
    }
    try {
      emit({ type: "stage", stage: "initializing" })
      if (!engine || engineKey !== pairKey) {
        const previous = engine
        engine = null
        engineKey = ""
        if (previous) await previous.unload()
        if (signal.aborted) return { status: "cancelled", run: null, responses: results }
        timer.startInitialization()
        const created = await options.createEngine(models, (message) => {
          emit({ type: "progress", modelId: models[0], message })
          emit({ type: "progress", modelId: models[1], message })
        })
        if (signal.aborted) {
          await created.unload()
          return { status: "cancelled", run: null, responses: results }
        }
        timer.finishInitialization()
        engine = created
        engineKey = pairKey
      }
      const activeEngine = engine
      if (!activeEngine) throw new Error("Local inference engine is unavailable.")
      emit({ type: "stage", stage: "generating" })
      timer.startGeneration()
      await Promise.all(models.map(async (modelId) => {
        if (signal.aborted) return
        emit({ type: "progress", modelId, message: "Generating locally on your device" })
        try {
          const stream = await activeEngine.chat.completions.create({
            model: modelId,
            messages: [{ role: "user", content: prompt }],
            stream: true,
            temperature: 0.7,
            max_tokens: 1024,
          })
          for await (const chunk of stream) {
            if (signal.aborted) break
            const content = chunk.choices?.[0]?.delta?.content
            if (typeof content === "string" && content.length) {
              results[modelId] = (results[modelId] || "") + content
              emit({ type: "response", modelId, content: results[modelId] })
            }
          }
        } catch (cause) {
          if (!signal.aborted) {
            emit({ type: "error", message: cause instanceof Error ? cause.message : "Local generation failed." })
          }
        }
      }))
      if (signal.aborted) return { status: "cancelled", run: null, responses: results }
      const run: SavedRun = {
        id: createId(createdAtMs),
        createdAt: new Date(createdAtMs).toISOString(),
        prompt,
        selectedModels: [...models] as [string, string],
        responses: results,
        scores: {},
        weights: { ...weights },
        durationMs: timer.finishGeneration(),
        initializationDurationMs: timer.initializationDurationMs(),
        ...(input.environment ? { environment: { ...input.environment } } : {}),
      }
      emit({ type: "completed", run })
      emit({ type: "stage", stage: "completed" })
      return { status: "completed", run, responses: results }
    } catch (cause) {
      if (!signal.aborted) {
        emit({ type: "error", message: cause instanceof Error ? cause.message : "Could not initialize local inference." })
        emit({ type: "stage", stage: "failed" })
        return { status: "failed", run: null, responses: results }
      }
      return { status: "cancelled", run: null, responses: results }
    } finally {
      if (active === controller) active = null
    }
  }

  function start(input: ComparisonInput): Promise<ComparisonOutcome> {
    if (disposed || unloading || active || activeTask) {
      return Promise.resolve({ status: "cancelled", run: null, responses: {} })
    }
    const task = run(input)
    activeTask = task
    return task.finally(() => {
      if (activeTask === task) activeTask = null
    })
  }

  return {
    start,
    cancel,
    isActive: () => active !== null,
    unload,
    hasLoadedEngine: () => engine !== null,
    dispose,
  }
}
