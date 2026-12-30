import type { SavedRun, ScoreEntry } from "./types"

export type SavedRunComparisonModel = {
  id: string
  label: string
  response: string
  score: ScoreEntry | null
}

export type SavedRunComparisonSnapshot = {
  runId: string
  createdAt: string
  prompt: string
  durationMs: number
  initializationDurationMs?: number
  models: [SavedRunComparisonModel, SavedRunComparisonModel]
}

function snapshot(run: SavedRun): SavedRunComparisonSnapshot {
  const firstId = run.selectedModels[0]
  const secondId = run.selectedModels[1]
  const toModel = (id: string): SavedRunComparisonModel => ({
    id,
    label: run.modelLabels?.[id] ?? id,
    response: typeof run.responses[id] === "string" ? run.responses[id] : "",
    score: run.scores[id] ? { ...run.scores[id] } : null,
  })
  const result: SavedRunComparisonSnapshot = {
    runId: run.id,
    createdAt: run.createdAt,
    prompt: run.prompt,
    durationMs: run.durationMs,
    models: [toModel(firstId), toModel(secondId)],
  }
  if (typeof run.initializationDurationMs === "number") {
    result.initializationDurationMs = run.initializationDurationMs
  }
  return result
}

export function compareSavedRuns(
  first: SavedRun,
  second: SavedRun
): [SavedRunComparisonSnapshot, SavedRunComparisonSnapshot] {
  return [snapshot(first), snapshot(second)]
}
