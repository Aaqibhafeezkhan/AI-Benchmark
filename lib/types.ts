export type ModelConfig = {
  id: string
  label: string
  color: string
  personality: string
  modelId?: string
  providers?: string[]
  providerCount?: number
  contextLength?: number
  throughput?: number
  firstTokenLatencyMs?: number
  createdAt?: number
}

export type ScoreEntry = { accuracy: number | null; tone: number | null; speed: number | null }

export type ScoreCriterion = keyof ScoreEntry

export type ScoreWeights = {
  accuracy: number
  tone: number
  speed: number
}

export type RunEnvironment = {
  webgpuAdapterAvailable: boolean
  logicalCoresBucket: "unknown" | "1-2" | "3-4" | "5-8" | "9+"
}

export type SavedRun = {
  id: string
  createdAt: string
  prompt: string
  selectedModels: [string, string]
  responses: Record<string, string>
  scores: Record<string, ScoreEntry>
  weights?: ScoreWeights
  modelLabels?: Record<string, string>
  importedAt?: string
  durationMs: number
  initializationDurationMs?: number
  environment?: RunEnvironment
}

export type ExportedRunModel = {
  id: string
  label: string
  size?: string
  description?: string
  response: string
  score: ScoreEntry | null
  weightedScore?: number | null
}

export type ExportedComparisonRun = {
  schemaVersion: number
  weights: ScoreWeights
  scoreRange: { min: number; max: number }
  exportedAt: string
  createdAt?: string
  durationMs?: number
  initializationDurationMs?: number
  environment?: RunEnvironment
  prompt: string
  models: [ExportedRunModel, ExportedRunModel]
  winner: string | "tie" | null
}

export type CompareAction =
  | { type: "SET_PROMPT"; payload: string }
  | { type: "SET_MODEL"; payload: { slot: 0 | 1; modelId: string } }
  | { type: "START_STREAM"; payload: { modelId: string } }
  | { type: "APPEND_CHUNK"; payload: { modelId: string; chunk: string } }
  | { type: "END_STREAM"; payload: { modelId: string } }
  | { type: "SET_SCORE"; payload: { modelId: string; field: keyof ScoreEntry; value: number } }
  | { type: "SET_WEIGHTS"; payload: ScoreWeights }
  | { type: "RESET_RESPONSES" }
  | { type: "RESTORE_RUN"; payload: { prompt: string; selectedModels: [string, string]; responses: Record<string, string>; scores: Record<string, ScoreEntry>; weights?: ScoreWeights } }

export type CompareState = {
  prompt: string
  selectedModels: [string, string]
  responses: Record<string, string>
  scores: Record<string, ScoreEntry>
  weights?: ScoreWeights
  streaming: Record<string, boolean>
}
