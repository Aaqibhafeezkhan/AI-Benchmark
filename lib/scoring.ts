import type { SavedRun, ScoreCriterion, ScoreEntry, ScoreWeights } from "./types"

export const SCORE_CRITERIA: readonly ScoreCriterion[] = ["accuracy", "tone", "speed"]

const CRITERION_LABELS: Record<ScoreCriterion, string> = {
  accuracy: "Accuracy",
  tone: "Clarity",
  speed: "Speed",
}

export const DEFAULT_SCORE_WEIGHTS: Readonly<ScoreWeights> = Object.freeze({
  accuracy: 1,
  tone: 1,
  speed: 1,
})

export const SCORE_RANGE = { min: 0, max: 10 } as const

const TIE_EPSILON = 1e-9

export type ScoreWeightsValidation =
  | {
      valid: true
      weights: ScoreWeights
      normalizedWeights: ScoreWeights
      totalWeight: number
    }
  | {
      valid: false
      error: string
    }

export function validateScoreWeights(input?: unknown): ScoreWeightsValidation {
  if (input === undefined) {
    return {
      valid: true,
      weights: { ...DEFAULT_SCORE_WEIGHTS },
      normalizedWeights: {
        accuracy: 1 / 3,
        tone: 1 / 3,
        speed: 1 / 3,
      },
      totalWeight: 3,
    }
  }

  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, error: "Scoring weights must be an object." }
  }

  const record = input as Record<string, unknown>
  const weights: ScoreWeights = {
    accuracy: DEFAULT_SCORE_WEIGHTS.accuracy,
    tone: DEFAULT_SCORE_WEIGHTS.tone,
    speed: DEFAULT_SCORE_WEIGHTS.speed,
  }

  for (const criterion of SCORE_CRITERIA) {
    const raw = record[criterion]
    if (raw === undefined) {
      weights[criterion] = DEFAULT_SCORE_WEIGHTS[criterion]
      continue
    }
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      return { valid: false, error: "Weight for " + criterion + " must be a finite number." }
    }
    if (raw < 0) {
      return { valid: false, error: "Weight for " + criterion + " must be 0 or greater." }
    }
    weights[criterion] = raw === 0 ? 0 : raw
  }

  const totalWeight = weights.accuracy + weights.tone + weights.speed
  if (!Number.isFinite(totalWeight)) {
    return { valid: false, error: "Total scoring weight must be finite." }
  }
  if (totalWeight <= 0) {
    return { valid: false, error: "At least one scoring weight must be greater than 0." }
  }

  const normalizedWeights: ScoreWeights = {
    accuracy: weights.accuracy / totalWeight,
    tone: weights.tone / totalWeight,
    speed: weights.speed / totalWeight,
  }

  return {
    valid: true,
    weights,
    normalizedWeights,
    totalWeight,
  }
}

export function normalizeScoreWeights(weights?: Partial<ScoreWeights> | null): ScoreWeights | null {
  const result = validateScoreWeights(weights)
  return result.valid ? result.normalizedWeights : null
}

export function resolveScoreWeights(weights?: unknown): ScoreWeights {
  const result = validateScoreWeights(weights)
  return result.valid ? result.weights : { ...DEFAULT_SCORE_WEIGHTS }
}

export function areEqualWeights(weights: Readonly<ScoreWeights>): boolean {
  return (
    weights.accuracy > 0 &&
    weights.accuracy === weights.tone &&
    weights.tone === weights.speed
  )
}

export function isDefaultScoreWeights(weights: Readonly<ScoreWeights>): boolean {
  return (
    weights.accuracy === DEFAULT_SCORE_WEIGHTS.accuracy &&
    weights.tone === DEFAULT_SCORE_WEIGHTS.tone &&
    weights.speed === DEFAULT_SCORE_WEIGHTS.speed
  )
}

export function parseScoreWeightDrafts(
  drafts: Record<ScoreCriterion, string>
): ScoreWeightsValidation {
  const candidate: ScoreWeights = {
    accuracy: 0,
    tone: 0,
    speed: 0,
  }
  for (const criterion of SCORE_CRITERIA) {
    const trimmed = drafts[criterion].trim()
    if (!/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      return {
        valid: false,
        error: "Enter a weight for " + CRITERION_LABELS[criterion] + " (0 or greater).",
      }
    }
    candidate[criterion] = Number(trimmed)
  }
  return validateScoreWeights(candidate)
}

export function sanitizeSavedRunWeights(run: SavedRun): SavedRun {
  const { weights, ...rest } = run
  if (weights === undefined) return run
  const validated = validateScoreWeights(weights)
  return validated.valid ? { ...rest, weights: validated.weights } : rest
}

export function calculateWeightedScore(
  score: Partial<ScoreEntry> | undefined,
  weights?: Partial<ScoreWeights> | null
): number | null {
  if (!score) return null
  const validated = validateScoreWeights(weights)
  if (!validated.valid) return null

  let weightedSum = 0
  for (const criterion of SCORE_CRITERIA) {
    const weight = validated.weights[criterion]
    if (weight === 0) continue
    const value = score[criterion]
    if (typeof value !== "number" || !Number.isFinite(value)) return null
    weightedSum += value * weight
  }

  if (Number.isFinite(weightedSum)) {
    const normalized = weightedSum / validated.totalWeight
    if (Number.isFinite(normalized)) {
      return normalized === 0 ? 0 : normalized
    }
  }

  let fallbackSum = 0
  for (const criterion of SCORE_CRITERIA) {
    if (validated.weights[criterion] === 0) continue
    const value = score[criterion] as number
    fallbackSum += value * validated.normalizedWeights[criterion]
  }
  return Number.isFinite(fallbackSum) ? (fallbackSum === 0 ? 0 : fallbackSum) : null
}

export function determineWinner(
  modelIds: readonly string[],
  scores: Record<string, Partial<ScoreEntry> | undefined>,
  weights?: Partial<ScoreWeights> | null
): string | "tie" | null {
  if (modelIds.length !== 2) return null
  const validated = validateScoreWeights(weights)
  if (!validated.valid) return null
  const first = calculateWeightedScore(scores[modelIds[0]], validated.weights)
  const second = calculateWeightedScore(scores[modelIds[1]], validated.weights)
  if (first === null || second === null) return null
  if (Math.abs(first - second) <= TIE_EPSILON) return "tie"
  return first > second ? modelIds[0] : modelIds[1]
}

export function formatWeightedScore(value: number): string {
  const rounded = Math.round(value * 100) / 100
  return String(rounded === 0 ? 0 : rounded)
}

export function emptyScore(): ScoreEntry {
  return { accuracy: null, tone: null, speed: null }
}
