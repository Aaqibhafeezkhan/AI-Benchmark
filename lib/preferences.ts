import { DEFAULT_SCORE_WEIGHTS, SCORE_CRITERIA, validateScoreWeights } from "./scoring"
import type { ScoreWeights } from "./types"

export const SCORE_WEIGHTS_PREFERENCE_KEY = "ai-benchmark:scoring-weights:v1"

export type ScoreWeightsStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

function defaultWeights(): ScoreWeights {
  return { ...DEFAULT_SCORE_WEIGHTS }
}

function hasOnlyScoringKeys(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  return Object.keys(value).every(key => SCORE_CRITERIA.includes(key as keyof ScoreWeights))
}

export function readPreferredScoreWeights(
  storage: Pick<ScoreWeightsStorage, "getItem"> | null | undefined
): ScoreWeights {
  if (!storage) return defaultWeights()
  try {
    const raw = storage.getItem(SCORE_WEIGHTS_PREFERENCE_KEY)
    if (raw === null) return defaultWeights()
    const parsed: unknown = JSON.parse(raw)
    if (!hasOnlyScoringKeys(parsed)) return defaultWeights()
    const result = validateScoreWeights(parsed)
    return result.valid ? { ...result.weights } : defaultWeights()
  } catch {
    return defaultWeights()
  }
}

export function writePreferredScoreWeights(
  storage: Pick<ScoreWeightsStorage, "setItem"> | null | undefined,
  weights: ScoreWeights
): boolean {
  if (!storage || !hasOnlyScoringKeys(weights)) return false
  const result = validateScoreWeights(weights)
  if (!result.valid) return false
  try {
    storage.setItem(SCORE_WEIGHTS_PREFERENCE_KEY, JSON.stringify(result.weights))
    return true
  } catch {
    return false
  }
}
