import { isValidIsoTimestamp } from "./run-transfer"

export type PromptPreset = {
  id: string
  name: string
  prompt: string
  createdAt: string
  updatedAt: string
}

export type StoredPromptPresets = {
  presets: PromptPreset[]
  unreadable: boolean
}

export type PresetMutationResult =
  | { ok: true; presets: PromptPreset[]; preset: PromptPreset }
  | { ok: false; error: string }

export type PresetDeleteResult =
  | { ok: true; presets: PromptPreset[] }
  | { ok: false; error: string }

export type PresetOptions = {
  now?: () => string
  idFactory?: () => string
}

export type PresetStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export const PROMPT_PRESET_STORAGE_KEY = "ai-benchmark:prompt-presets:v1"
export const MAX_PROMPT_PRESETS = 20
export const MAX_PRESET_NAME_LENGTH = 60
export const MAX_PRESET_PROMPT_LENGTH = 4000
const MAX_PRESET_ID_LENGTH = 120

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function nameKey(name: string): string {
  return normalizePresetName(name).toLowerCase()
}

function timestampOrNow(value: string | undefined): string {
  if (isValidIsoTimestamp(value)) return value
  return new Date().toISOString()
}

function defaultIdFactory(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return "preset-" + cryptoApi.randomUUID()
  return "preset-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10)
}

function uniqueId(presets: readonly PromptPreset[], idFactory: () => string): string {
  const existing = new Set(presets.map((preset) => preset.id))
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = idFactory()
    if (typeof candidate === "string" && candidate.trim().length > 0 && candidate.length <= MAX_PRESET_ID_LENGTH && !existing.has(candidate)) return candidate
  }
  let candidate = defaultIdFactory()
  while (existing.has(candidate) || candidate.length > MAX_PRESET_ID_LENGTH) candidate = defaultIdFactory()
  return candidate
}

export function normalizePresetName(name: string): string {
  return name.replace(/\s+/g, " ").trim()
}

export function validatePresetName(name: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof name !== "string") return { ok: false, error: "Enter a preset name." }
  const value = normalizePresetName(name)
  if (!value) return { ok: false, error: "Enter a preset name." }
  if (value.length > MAX_PRESET_NAME_LENGTH) return { ok: false, error: `Preset names can be at most ${MAX_PRESET_NAME_LENGTH} characters.` }
  return { ok: true, value }
}

export function validatePresetPrompt(prompt: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof prompt !== "string" || !prompt.trim()) return { ok: false, error: "Enter prompt text before saving a preset." }
  if (prompt.length > MAX_PRESET_PROMPT_LENGTH) return { ok: false, error: `Preset prompts can be at most ${MAX_PRESET_PROMPT_LENGTH} characters.` }
  return { ok: true, value: prompt }
}

export function getPromptPreset(presets: readonly PromptPreset[], id: string): PromptPreset | null {
  return presets.find((preset) => preset.id === id) ?? null
}

export function parseStoredPromptPresets(raw: string | null): StoredPromptPresets {
  if (raw === null) return { presets: [], unreadable: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { presets: [], unreadable: true }
  }
  if (!Array.isArray(parsed)) return { presets: [], unreadable: true }
  const presets: PromptPreset[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const item of parsed) {
    if (presets.length >= MAX_PROMPT_PRESETS) break
    if (!isPlainRecord(item)) continue
    const id = typeof item.id === "string" ? item.id.trim() : ""
    if (!id || id.length > MAX_PRESET_ID_LENGTH || ids.has(id)) continue
    const name = validatePresetName(item.name)
    if (!name.ok || names.has(nameKey(name.value))) continue
    const prompt = validatePresetPrompt(item.prompt)
    if (!prompt.ok) continue
    if (!isValidIsoTimestamp(item.createdAt) || !isValidIsoTimestamp(item.updatedAt)) continue
    ids.add(id)
    names.add(nameKey(name.value))
    presets.push({ id, name: name.value, prompt: prompt.value, createdAt: item.createdAt, updatedAt: item.updatedAt })
  }
  return { presets, unreadable: false }
}

export function readPromptPresets(storage: Pick<PresetStorage, "getItem"> | null | undefined): StoredPromptPresets {
  if (!storage) return { presets: [], unreadable: true }
  try {
    return parseStoredPromptPresets(storage.getItem(PROMPT_PRESET_STORAGE_KEY))
  } catch {
    return { presets: [], unreadable: true }
  }
}

export function persistPromptPresets(storage: Pick<PresetStorage, "setItem"> | null | undefined, presets: readonly PromptPreset[]): boolean {
  if (!storage) return false
  try {
    storage.setItem(PROMPT_PRESET_STORAGE_KEY, JSON.stringify(presets.slice(0, MAX_PROMPT_PRESETS)))
    return true
  } catch {
    return false
  }
}

export function addPromptPreset(
  presets: readonly PromptPreset[],
  input: { name: unknown; prompt: unknown },
  options: PresetOptions = {},
): PresetMutationResult {
  const name = validatePresetName(input.name)
  if (!name.ok) return { ok: false, error: name.error }
  const prompt = validatePresetPrompt(input.prompt)
  if (!prompt.ok) return { ok: false, error: prompt.error }
  const key = nameKey(name.value)
  if (presets.some((preset) => nameKey(preset.name) === key)) {
    return { ok: false, error: `A preset named "${name.value}" already exists.` }
  }
  if (presets.length >= MAX_PROMPT_PRESETS) {
    return { ok: false, error: `You can save up to ${MAX_PROMPT_PRESETS} presets. Delete one before adding another.` }
  }
  const timestamp = timestampOrNow(options.now ? options.now() : undefined)
  const id = uniqueId(presets, options.idFactory ?? defaultIdFactory)
  const preset: PromptPreset = { id, name: name.value, prompt: prompt.value, createdAt: timestamp, updatedAt: timestamp }
  return { ok: true, presets: [...presets, preset], preset }
}

export function renamePromptPreset(
  presets: readonly PromptPreset[],
  id: string,
  name: unknown,
  options: Pick<PresetOptions, "now"> = {},
): PresetMutationResult {
  const index = typeof id === "string" ? presets.findIndex((preset) => preset.id === id) : -1
  if (index === -1) return { ok: false, error: "That preset no longer exists." }
  const validated = validatePresetName(name)
  if (!validated.ok) return { ok: false, error: validated.error }
  const key = nameKey(validated.value)
  if (presets.some((preset, presetIndex) => presetIndex !== index && nameKey(preset.name) === key)) {
    return { ok: false, error: `A preset named "${validated.value}" already exists.` }
  }
  const current = presets[index]
  if (!current) return { ok: false, error: "That preset no longer exists." }
  if (current.name === validated.value) return { ok: true, presets: [...presets], preset: current }
  const updated: PromptPreset = { ...current, name: validated.value, updatedAt: timestampOrNow(options.now ? options.now() : undefined) }
  const next = [...presets]
  next[index] = updated
  return { ok: true, presets: next, preset: updated }
}

export function deletePromptPreset(presets: readonly PromptPreset[], id: string): PresetDeleteResult {
  const index = typeof id === "string" ? presets.findIndex((preset) => preset.id === id) : -1
  if (index === -1) return { ok: false, error: "That preset no longer exists." }
  return { ok: true, presets: presets.filter((preset, presetIndex) => presetIndex !== index) }
}
