export type MonotonicClock = () => number

export function monotonicNow(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now()
  }
  return Date.now()
}

export type RunTimer = {
  startInitialization: () => void
  finishInitialization: () => number
  startGeneration: () => void
  finishGeneration: () => number
  initializationDurationMs: () => number
  generationDurationMs: () => number
}

function elapsedMs(startedAt: number, finishedAt: number): number {
  return Math.max(0, Math.round(finishedAt - startedAt))
}

export function createRunTimer(now: MonotonicClock = monotonicNow): RunTimer {
  let initializationStartedAt: number | null = null
  let initializationMs: number | null = null
  let generationStartedAt: number | null = null
  let generationMs: number | null = null

  return {
    startInitialization() {
      if (generationStartedAt !== null) throw new Error("Model initialization cannot start after generation.")
      if (initializationStartedAt !== null) throw new Error("Model initialization has already started.")
      initializationStartedAt = now()
    },
    finishInitialization() {
      if (initializationStartedAt === null) throw new Error("Model initialization has not started.")
      if (initializationMs !== null) throw new Error("Model initialization has already finished.")
      const finishedAt = now()
      initializationMs = elapsedMs(initializationStartedAt, finishedAt)
      return initializationMs
    },
    startGeneration() {
      if (initializationStartedAt !== null && initializationMs === null) {
        throw new Error("Model initialization must finish before generation starts.")
      }
      if (generationStartedAt !== null) throw new Error("Response generation has already started.")
      generationStartedAt = now()
    },
    finishGeneration() {
      if (generationStartedAt === null) throw new Error("Response generation has not started.")
      if (generationMs !== null) throw new Error("Response generation has already finished.")
      const finishedAt = now()
      generationMs = elapsedMs(generationStartedAt, finishedAt)
      return generationMs
    },
    initializationDurationMs() {
      return initializationMs ?? 0
    },
    generationDurationMs() {
      return generationMs ?? 0
    },
  }
}

export function formatRunTiming(durationMs: number, initializationDurationMs?: number): string {
  const generationMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0
  const generationLabel = (generationMs / 1000).toFixed(1) + "s"
  if (initializationDurationMs === undefined) return generationLabel + " recorded"
  if (!Number.isFinite(initializationDurationMs) || initializationDurationMs <= 0) return generationLabel + " generation"
  return generationLabel + " generation · " + (initializationDurationMs / 1000).toFixed(1) + "s model setup"
}
