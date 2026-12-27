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

export type SavedRun = {
  id: string
  createdAt: string
  prompt: string
  selectedModels: [string, string]
  responses: Record<string, string>
  scores: Record<string, ScoreEntry>
  weights?: ScoreWeights
  modelLabels?: Record<string, string>
  durationMs: number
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
