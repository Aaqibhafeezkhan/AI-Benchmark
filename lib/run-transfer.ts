import { calculateWeightedScore, determineWinner, SCORE_CRITERIA, SCORE_RANGE, validateScoreWeights } from "./scoring"
import type { ExportedComparisonRun, ExportedRunModel, RunEnvironment, SavedRun, ScoreEntry, ScoreWeights } from "./types"
import { validateRunEnvironment } from "./run-environment"

export const RUN_EXPORT_SCHEMA_VERSION = 1
export const MAX_IMPORT_BYTES = 512 * 1024
export const MAX_PROMPT_LENGTH = 20_000
export const MAX_RESPONSE_LENGTH = 200_000
export const MAX_MODEL_ID_LENGTH = 200
export const MAX_MODEL_LABEL_LENGTH = 200

const FORBIDDEN_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype", "tie"])
const ISO_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/

export type ImportSourceFormat = "v1" | "legacy-unversioned"

export type ImportRunOptions = {
  maxBytes?: number
  byteLength?: number
  idFactory?: () => string
  now?: () => string
}

export type ImportRunResult =
  | {
      ok: true
      run: SavedRun
      sourceFormat: ImportSourceFormat
      winner: string | "tie" | null
    }
  | {
      ok: false
      error: string
    }

export type ImportHistoryResult =
  | {
      ok: true
      run: SavedRun
      sourceFormat: ImportSourceFormat
      winner: string | "tie" | null
      history: SavedRun[]
    }
  | {
      ok: false
      error: string
      history: readonly SavedRun[]
    }

export type BuildRunExportInput = {
  prompt: string
  models: readonly {
    id: string
    label: string
    size?: string
    description?: string
  }[]
  responses: Record<string, string>
  scores: Record<string, ScoreEntry | undefined>
  weights?: ScoreWeights
  createdAt?: string
  durationMs?: number
  initializationDurationMs?: number
  environment?: RunEnvironment
  exportedAt?: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

export function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false
  const match = ISO_TIMESTAMP_PATTERN.exec(value)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])

  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  if (hour > 23 || minute > 59 || second > 59) return false

  const calendarCheck = new Date(Date.UTC(year, month - 1, day))
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return false
  }

  if (match[7] !== "Z") {
    const offsetHour = Number(match[9])
    const offsetMinute = Number(match[10])
    if (offsetHour > 23 || offsetMinute > 59) return false
  }

  return Number.isFinite(Date.parse(value))
}

export function validateImportFileSize(
  byteLength: number,
  maxBytes: number = MAX_IMPORT_BYTES
): { ok: true } | { ok: false; error: string } {
  if (!Number.isFinite(byteLength) || byteLength < 0) {
    return { ok: false, error: "Import file size is invalid." }
  }
  if (byteLength === 0) {
    return { ok: false, error: "Import file is empty." }
  }
  if (byteLength > maxBytes) {
    const limitKb = Math.max(1, Math.round(maxBytes / 1024))
    return { ok: false, error: "Import file exceeds the " + limitKb + " KB size limit." }
  }
  return { ok: true }
}

function validateModelScore(
  rawScore: unknown,
  modelId: string
): { ok: true; score: ScoreEntry | null } | { ok: false; error: string } {
  if (rawScore === null || rawScore === undefined) {
    return { ok: true, score: null }
  }
  if (!isPlainRecord(rawScore)) {
    return { ok: false, error: "Score for model " + modelId + " must be an object or null." }
  }

  const keys = Object.keys(rawScore)
  for (const key of keys) {
    if (!SCORE_CRITERIA.includes(key as keyof ScoreEntry)) {
      return { ok: false, error: "Score for model " + modelId + " contains an unsupported field: " + key + "." }
    }
  }

  for (const field of SCORE_CRITERIA) {
    if (!hasOwn(rawScore, field)) {
      return { ok: false, error: "Score for model " + modelId + " must include accuracy, tone, and speed fields." }
    }
  }

  const parsed: ScoreEntry = { accuracy: null, tone: null, speed: null }
  for (const field of SCORE_CRITERIA) {
    const value = rawScore[field]
    if (value === null) {
      parsed[field] = null
      continue
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < SCORE_RANGE.min || value > SCORE_RANGE.max) {
      return {
        ok: false,
        error: "Score field " + field + " for model " + modelId + " must be null or a number between 0 and 10.",
      }
    }
    parsed[field] = value === 0 ? 0 : value
  }

  return { ok: true, score: parsed }
}

function validateExportedModel(
  rawModel: unknown,
  index: number
): { ok: true; model: ExportedRunModel } | { ok: false; error: string } {
  const position = index + 1
  if (!isPlainRecord(rawModel)) {
    return { ok: false, error: "Model entry " + position + " must be an object." }
  }

  const rawId = rawModel.id
  if (typeof rawId !== "string" || rawId.trim().length === 0) {
    return { ok: false, error: "Model entry " + position + " must include a non-empty string id." }
  }
  if (rawId.length > MAX_MODEL_ID_LENGTH) {
    return { ok: false, error: "Model entry " + position + " id exceeds the maximum length." }
  }
  if (FORBIDDEN_KEYS.has(rawId)) {
    return { ok: false, error: "Model entry " + position + " uses a reserved identifier." }
  }

  const rawLabel = rawModel.label
  if (typeof rawLabel !== "string" || rawLabel.trim().length === 0) {
    return { ok: false, error: "Model entry " + position + " must include a non-empty label." }
  }
  if (rawLabel.length > MAX_MODEL_LABEL_LENGTH) {
    return { ok: false, error: "Model entry " + position + " label exceeds the maximum length." }
  }

  const rawResponse = rawModel.response
  if (typeof rawResponse !== "string") {
    return { ok: false, error: "Model entry " + position + " must include a string response." }
  }
  if (rawResponse.length > MAX_RESPONSE_LENGTH) {
    return { ok: false, error: "Model entry " + position + " response exceeds the maximum length." }
  }

  const rawSize = rawModel.size
  if (rawSize !== undefined && (typeof rawSize !== "string" || rawSize.length > 100)) {
    return { ok: false, error: "Model entry " + position + " size must be a short string." }
  }
  const rawDescription = rawModel.description
  if (rawDescription !== undefined && (typeof rawDescription !== "string" || rawDescription.length > 500)) {
    return { ok: false, error: "Model entry " + position + " description must be a string." }
  }

  const scoreCheck = validateModelScore(rawModel.score, rawId)
  if (!scoreCheck.ok) {
    return scoreCheck
  }

  const model: ExportedRunModel = {
    id: rawId,
    label: rawLabel,
    response: rawResponse,
    score: scoreCheck.score,
  }
  if (rawSize !== undefined) model.size = rawSize
  if (rawDescription !== undefined) model.description = rawDescription

  return { ok: true, model }
}

export function createRunExportPayload(input: BuildRunExportInput): ExportedComparisonRun {
  if (input.models.length !== 2) {
    throw new Error("Comparison run export requires exactly 2 models.")
  }

  const validated = validateScoreWeights(input.weights)
  if (!validated.valid) throw new Error(validated.error)
  const { weights } = validated
  const exportedModels = input.models.map((model): ExportedRunModel => {
    const entry: ExportedRunModel = {
      id: model.id,
      label: model.label,
      response: input.responses[model.id] || "",
      score: input.scores[model.id] ?? null,
      weightedScore: calculateWeightedScore(input.scores[model.id], weights),
    }
    if (model.size !== undefined) entry.size = model.size
    if (model.description !== undefined) entry.description = model.description
    return entry
  }) as [ExportedRunModel, ExportedRunModel]

  const selectedIds: [string, string] = [exportedModels[0].id, exportedModels[1].id]
  const payload: ExportedComparisonRun = {
    schemaVersion: RUN_EXPORT_SCHEMA_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    prompt: input.prompt,
    models: exportedModels,
    weights,
    scoreRange: SCORE_RANGE,
    winner: determineWinner(selectedIds, input.scores, weights),
  }
  if (input.createdAt !== undefined && isValidIsoTimestamp(input.createdAt)) {
    payload.createdAt = input.createdAt
  }
  if (typeof input.durationMs === "number" && Number.isFinite(input.durationMs) && input.durationMs >= 0) {
    payload.durationMs = input.durationMs
  }
  if (
    typeof input.initializationDurationMs === "number" &&
    Number.isFinite(input.initializationDurationMs) &&
    input.initializationDurationMs >= 0
  ) {
    payload.initializationDurationMs = input.initializationDurationMs
  }
  if (input.environment !== undefined) {
    const environment = validateRunEnvironment(input.environment)
    if (!environment) throw new Error("Run environment metadata is invalid.")
    payload.environment = environment
  }
  return payload
}

export function parseImportedRun(rawJson: string, options: ImportRunOptions = {}): ImportRunResult {
  if (typeof rawJson !== "string") {
    return { ok: false, error: "Import payload must be a JSON string." }
  }

  const maxBytes = options.maxBytes ?? MAX_IMPORT_BYTES
  if (options.byteLength !== undefined) {
    const declaredSizeCheck = validateImportFileSize(options.byteLength, maxBytes)
    if (!declaredSizeCheck.ok) return declaredSizeCheck
  }

  const actualBytes = new TextEncoder().encode(rawJson).byteLength
  const sizeCheck = validateImportFileSize(actualBytes, maxBytes)
  if (!sizeCheck.ok) return sizeCheck

  if (rawJson.trim().length === 0) {
    return { ok: false, error: "Import file is empty." }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { ok: false, error: "Invalid JSON file. Choose a valid AI Benchmark run export." }
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "Export file must contain a top-level JSON object." }
  }

  let sourceFormat: ImportSourceFormat = "legacy-unversioned"
  if (hasOwn(parsed, "schemaVersion") && parsed.schemaVersion !== undefined) {
    const rawVersion = parsed.schemaVersion
    if (
      typeof rawVersion !== "number" ||
      !Number.isInteger(rawVersion) ||
      rawVersion !== RUN_EXPORT_SCHEMA_VERSION
    ) {
      return {
        ok: false,
        error:
          "Unsupported export schema version. Supported version: " +
          RUN_EXPORT_SCHEMA_VERSION +
          " (or legacy unversioned exports).",
      }
    }
    sourceFormat = "v1"
  }

  const rawExportedAt = parsed.exportedAt
  if (!isValidIsoTimestamp(rawExportedAt)) {
    return { ok: false, error: "Export is missing a valid ISO-8601 exportedAt timestamp." }
  }

  const rawCreatedAt = parsed.createdAt
  if (rawCreatedAt !== undefined && !isValidIsoTimestamp(rawCreatedAt)) {
    return { ok: false, error: "Export contains an invalid ISO-8601 createdAt timestamp." }
  }

  const rawDurationMs = parsed.durationMs
  if (
    rawDurationMs !== undefined &&
    (typeof rawDurationMs !== "number" || !Number.isFinite(rawDurationMs) || rawDurationMs < 0)
  ) {
    return { ok: false, error: "Export contains an invalid durationMs value." }
  }

  const rawInitializationDurationMs = parsed.initializationDurationMs
  if (
    rawInitializationDurationMs !== undefined &&
    (typeof rawInitializationDurationMs !== "number" ||
      !Number.isFinite(rawInitializationDurationMs) ||
      rawInitializationDurationMs < 0)
  ) {
    return { ok: false, error: "Export contains an invalid initializationDurationMs value." }
  }

  const rawEnvironment = parsed.environment
  const environment = rawEnvironment === undefined ? undefined : validateRunEnvironment(rawEnvironment)
  if (rawEnvironment !== undefined && !environment) {
    return { ok: false, error: "Export contains invalid environment metadata." }
  }

  const rawPrompt = parsed.prompt
  if (typeof rawPrompt !== "string" || rawPrompt.trim().length === 0) {
    return { ok: false, error: "Export must include a non-empty prompt." }
  }
  if (rawPrompt.length > MAX_PROMPT_LENGTH) {
    return { ok: false, error: "Export prompt exceeds the " + MAX_PROMPT_LENGTH + "-character limit." }
  }

  const rawModels = parsed.models
  if (!Array.isArray(rawModels) || rawModels.length !== 2) {
    return { ok: false, error: "Export must include exactly 2 model entries." }
  }

  const firstModelCheck = validateExportedModel(rawModels[0], 0)
  if (!firstModelCheck.ok) return firstModelCheck
  const secondModelCheck = validateExportedModel(rawModels[1], 1)
  if (!secondModelCheck.ok) return secondModelCheck

  const firstModel = firstModelCheck.model
  const secondModel = secondModelCheck.model
  if (firstModel.id === secondModel.id) {
    return { ok: false, error: "Export must compare two distinct models." }
  }

  const selectedModels: [string, string] = [firstModel.id, secondModel.id]
  const responses: Record<string, string> = {
    [firstModel.id]: firstModel.response,
    [secondModel.id]: secondModel.response,
  }
  const scores: Record<string, ScoreEntry> = {}
  if (firstModel.score !== null) scores[firstModel.id] = firstModel.score
  if (secondModel.score !== null) scores[secondModel.id] = secondModel.score

  const rawWeights = parsed.weights
  if (isPlainRecord(rawWeights) && Object.keys(rawWeights).some(key => !SCORE_CRITERIA.some(criterion => criterion === key))) {
    return { ok: false, error: "Export contains an unknown scoring weight." }
  }
  const validated = validateScoreWeights(rawWeights)
  if (!validated.valid) return { ok: false, error: validated.error }
  const computedWinner = determineWinner(selectedModels, scores, validated.weights)
  const rawWinner = parsed.winner
  if (rawWinner !== undefined && rawWinner !== computedWinner) {
    return { ok: false, error: "Export winner does not match the scores and weights." }
  }

  const importedAt = options.now ? options.now() : new Date().toISOString()
  const createdAt = rawCreatedAt !== undefined ? rawCreatedAt : rawExportedAt
  const durationMs = rawDurationMs ?? 0
  const id = options.idFactory
    ? options.idFactory()
    : typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : "import-" + Date.now()

  const run: SavedRun = {
    id,
    createdAt,
    prompt: rawPrompt,
    selectedModels,
    responses,
    scores,
    weights: validated.weights,
    durationMs,
    modelLabels: {
      [firstModel.id]: firstModel.label,
      [secondModel.id]: secondModel.label,
    },
    importedAt,
    ...(environment ? { environment } : {}),
  }
  if (rawInitializationDurationMs !== undefined) {
    run.initializationDurationMs = rawInitializationDurationMs
  }

  return {
    ok: true,
    run,
    sourceFormat,
    winner: computedWinner,
  }
}

export function prependSavedRun(
  existingHistory: readonly SavedRun[],
  run: SavedRun,
  maxRuns: number = 30
): SavedRun[] {
  return [run, ...existingHistory.filter((item) => item.id !== run.id)].slice(0, maxRuns)
}

export function applyImportedRunToHistory(
  rawJson: string,
  existingHistory: readonly SavedRun[],
  options: ImportRunOptions & { maxRuns?: number } = {}
): ImportHistoryResult {
  const result = parseImportedRun(rawJson, options)
  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
      history: existingHistory,
    }
  }
  return {
    ok: true,
    run: result.run,
    sourceFormat: result.sourceFormat,
    winner: result.winner,
    history: prependSavedRun(existingHistory, result.run, options.maxRuns ?? 30),
  }
}
