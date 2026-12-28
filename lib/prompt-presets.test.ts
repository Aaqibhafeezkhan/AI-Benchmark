import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import {
  addPromptPreset,
  deletePromptPreset,
  getPromptPreset,
  MAX_PRESET_NAME_LENGTH,
  MAX_PRESET_PROMPT_LENGTH,
  MAX_PROMPT_PRESETS,
  normalizePresetName,
  parseStoredPromptPresets,
  persistPromptPresets,
  PROMPT_PRESET_STORAGE_KEY,
  readPromptPresets,
  renamePromptPreset,
  validatePresetName,
  validatePresetPrompt,
  type PromptPreset,
} from "./prompt-presets"

const NOW = "2026-12-28T04:00:00.000Z"
const LATER = "2026-12-28T05:30:00.000Z"

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem(key: string) {
      return values.has(key) ? values.get(key) ?? null : null
    },
    setItem(key: string, value: string) {
      values.set(key, value)
    },
  }
}

function fixedOptions(id = "preset-test-1", now = NOW) {
  return { idFactory: () => id, now: () => now }
}

function makePreset(index: number): PromptPreset {
  return {
    id: `preset-${index}`,
    name: `Preset ${index}`,
    prompt: `Prompt text ${index}`,
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function addValid(presets: readonly PromptPreset[], name: string, prompt = "Explain the tradeoffs.") {
  const result = addPromptPreset(presets, { name, prompt }, fixedOptions(`id-${presets.length + 1}`))
  if (!result.ok) throw new Error(result.error)
  return result
}

describe("prompt preset validation", () => {
  it("normalizes names and rejects blank or oversized names", () => {
    assert.equal(normalizePresetName("  Code   review\n plan  "), "Code review plan")
    assert.deepEqual(validatePresetName("  Code   review  "), { ok: true, value: "Code review" })
    assert.equal(validatePresetName("   ").ok, false)
    assert.equal(validatePresetName("").ok, false)
    assert.equal(validatePresetName(42).ok, false)
    assert.equal(validatePresetName(null).ok, false)
    const longest = "a".repeat(MAX_PRESET_NAME_LENGTH)
    assert.equal(validatePresetName(longest).ok, true)
    const tooLong = validatePresetName("a".repeat(MAX_PRESET_NAME_LENGTH + 1))
    assert.equal(tooLong.ok, false)
    assert.match(tooLong.ok ? "" : tooLong.error, /60 characters/)
    assert.equal(validatePresetName("  " + longest + "  ").ok, true)
  })

  it("requires non-blank prompt text within the editor limit", () => {
    assert.deepEqual(validatePresetPrompt("Summarize the report."), { ok: true, value: "Summarize the report." })
    for (const prompt of ["", "   \n\t ", null, undefined, 7]) {
      const result = validatePresetPrompt(prompt)
      assert.equal(result.ok, false)
    }
    const longest = "p".repeat(MAX_PRESET_PROMPT_LENGTH)
    assert.equal(validatePresetPrompt(longest).ok, true)
    const tooLong = validatePresetPrompt("p".repeat(MAX_PRESET_PROMPT_LENGTH + 1))
    assert.equal(tooLong.ok, false)
    assert.match(tooLong.ok ? "" : tooLong.error, /4000 characters/)
  })
})

describe("prompt preset manager", () => {
  it("adds a preset with normalized name, untouched prompt and timestamps", () => {
    const result = addPromptPreset([], { name: "  Weekly   review ", prompt: "  Compare these answers.\nKeep it short.  " }, fixedOptions("preset-1"))
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.preset, {
      id: "preset-1",
      name: "Weekly review",
      prompt: "  Compare these answers.\nKeep it short.  ",
      createdAt: NOW,
      updatedAt: NOW,
    })
    assert.deepEqual(result.presets, [result.preset])
  })

  it("rejects duplicate names case-insensitively and after whitespace normalization", () => {
    const first = addValid([], "Study plan")
    for (const duplicate of ["Study plan", "study plan", "  STUDY   PLAN  "]) {
      const result = addPromptPreset(first.presets, { name: duplicate, prompt: "Another prompt" }, fixedOptions("preset-2"))
      assert.equal(result.ok, false)
      assert.match(result.ok ? "" : result.error, /already exists/)
    }
    const different = addPromptPreset(first.presets, { name: "Study plan v2", prompt: "Another prompt" }, fixedOptions("preset-2"))
    assert.equal(different.ok, true)
  })

  it("allows the same prompt text under different names", () => {
    const first = addValid([], "Short review", "Same prompt")
    const second = addValid(first.presets, "Long review", "Same prompt")
    assert.equal(second.presets.length, 2)
  })

  it("rejects blank input and invalid names or prompts without changing the list", () => {
    const start = [makePreset(1)]
    const blankName = addPromptPreset(start, { name: "  ", prompt: "Valid" }, fixedOptions())
    assert.equal(blankName.ok, false)
    const blankPrompt = addPromptPreset(start, { name: "Valid", prompt: "  " }, fixedOptions())
    assert.equal(blankPrompt.ok, false)
    const longName = addPromptPreset(start, { name: "n".repeat(MAX_PRESET_NAME_LENGTH + 1), prompt: "Valid" }, fixedOptions())
    assert.equal(longName.ok, false)
    const longPrompt = addPromptPreset(start, { name: "Valid", prompt: "p".repeat(MAX_PRESET_PROMPT_LENGTH + 1) }, fixedOptions())
    assert.equal(longPrompt.ok, false)
  })

  it("enforces the preset count limit and frees a slot after deletion", () => {
    let presets: PromptPreset[] = []
    for (let index = 1; index <= MAX_PROMPT_PRESETS; index++) presets = addValid(presets, `Preset ${index}`).presets
    const overflow = addPromptPreset(presets, { name: "One too many", prompt: "Prompt" }, fixedOptions())
    assert.equal(overflow.ok, false)
    assert.match(overflow.ok ? "" : overflow.error, /up to 20 presets/)
    const removed = deletePromptPreset(presets, presets[0].id)
    assert.equal(removed.ok, true)
    if (!removed.ok) return
    const added = addPromptPreset(removed.presets, { name: "One too many", prompt: "Prompt" }, fixedOptions("preset-new"))
    assert.equal(added.ok, true)
    if (added.ok) assert.equal(added.presets.length, MAX_PROMPT_PRESETS)
  })

  it("renames a preset, keeps createdAt, updates updatedAt and rejects duplicates", () => {
    const first = addValid([], "First", "Prompt one")
    const second = addValid(first.presets, "Second", "Prompt two")
    const renamed = renamePromptPreset(second.presets, second.preset.id, "  Second   name ", { now: () => LATER })
    assert.equal(renamed.ok, true)
    if (!renamed.ok) return
    assert.equal(renamed.preset.name, "Second name")
    assert.equal(renamed.preset.createdAt, NOW)
    assert.equal(renamed.preset.updatedAt, LATER)
    assert.equal(renamed.presets[0].name, "First")
    assert.equal(getPromptPreset(renamed.presets, second.preset.id)?.name, "Second name")
    const duplicate = renamePromptPreset(renamed.presets, second.preset.id, "first", { now: () => LATER })
    assert.equal(duplicate.ok, false)
    assert.match(duplicate.ok ? "" : duplicate.error, /already exists/)
    const sameName = renamePromptPreset(renamed.presets, second.preset.id, "SECOND NAME", { now: () => LATER })
    assert.equal(sameName.ok, true)
    if (sameName.ok) assert.equal(sameName.preset.name, "SECOND NAME")
    const blank = renamePromptPreset(renamed.presets, second.preset.id, "  ", { now: () => LATER })
    assert.equal(blank.ok, false)
    const missing = renamePromptPreset(renamed.presets, "missing", "Name", { now: () => LATER })
    assert.equal(missing.ok, false)
    assert.match(missing.ok ? "" : missing.error, /no longer exists/)
  })

  it("deletes only the requested preset and rejects unknown ids", () => {
    const first = addValid([], "Keep", "Prompt one")
    const second = addValid(first.presets, "Remove", "Prompt two")
    const removed = deletePromptPreset(second.presets, second.preset.id)
    assert.equal(removed.ok, true)
    if (removed.ok) {
      assert.deepEqual(removed.presets.map((preset) => preset.name), ["Keep"])
      assert.equal(getPromptPreset(removed.presets, second.preset.id), null)
    }
    const missing = deletePromptPreset(second.presets, "missing")
    assert.equal(missing.ok, false)
    assert.match(missing.ok ? "" : missing.error, /no longer exists/)
  })

  it("generates distinct ids by default", () => {
    const first = addPromptPreset([], { name: "One", prompt: "Prompt" })
    assert.equal(first.ok, true)
    if (!first.ok) return
    const second = addPromptPreset(first.presets, { name: "Two", prompt: "Prompt" })
    assert.equal(second.ok, true)
    if (second.ok) assert.notEqual(second.preset.id, first.preset.id)
    assert.equal(addPromptPreset([], { name: "Saved", prompt: "Prompt" }).ok, true)
  })
})

describe("prompt preset persistence", () => {
  it("round-trips presets through storage under a dedicated key", () => {
    const storage = memoryStorage()
    const first = addValid([], "First", "Prompt one")
    const second = addValid(first.presets, "Second", "Prompt two")
    assert.equal(persistPromptPresets(storage, second.presets), true)
    assert.ok(storage.values.has(PROMPT_PRESET_STORAGE_KEY))
    const stored = readPromptPresets(storage)
    assert.equal(stored.unreadable, false)
    assert.deepEqual(stored.presets, second.presets)
  })

  it("treats absent data as empty and unreadable data as an error", () => {
    assert.deepEqual(readPromptPresets(memoryStorage()), { presets: [], unreadable: false })
    for (const raw of ["{not json", '{"presets":[]}', "42", '"text"', "null"]) {
      assert.deepEqual(parseStoredPromptPresets(raw), { presets: [], unreadable: true })
    }
    assert.equal(readPromptPresets(null).unreadable, true)
    const throwing = {
      getItem() {
        throw new Error("blocked")
      },
      setItem() {
        throw new Error("blocked")
      },
    }
    assert.deepEqual(readPromptPresets(throwing), { presets: [], unreadable: true })
    assert.equal(persistPromptPresets(throwing, [makePreset(1)]), false)
    assert.equal(persistPromptPresets(null, [makePreset(1)]), false)
  })

  it("drops malformed stored entries and keeps valid ones", () => {
    const valid = addValid([], "Valid", "Prompt text").preset
    const entries: unknown[] = [
      null,
      "string",
      42,
      [],
      { ...valid, id: "" },
      { ...valid, id: 7 },
      { ...valid, id: "  " },
      { ...valid, id: "x".repeat(121) },
      { ...valid, id: "no-name", name: "   " },
      { ...valid, id: "long-name", name: "n".repeat(MAX_PRESET_NAME_LENGTH + 1) },
      { ...valid, id: "bad-name-type", name: 5 },
      { ...valid, id: "no-prompt", prompt: "" },
      { ...valid, id: "blank-prompt", prompt: " \n " },
      { ...valid, id: "long-prompt", prompt: "p".repeat(MAX_PRESET_PROMPT_LENGTH + 1) },
      { ...valid, id: "bad-prompt-type", prompt: 12 },
      { ...valid, id: "bad-created", createdAt: "yesterday" },
      { ...valid, id: "bad-updated", updatedAt: "2026-13-40T00:00:00.000Z" },
      valid,
      { ...valid, name: "  valid  " },
      { ...valid, id: valid.id },
    ]
    const parsed = parseStoredPromptPresets(JSON.stringify(entries))
    assert.equal(parsed.unreadable, false)
    assert.deepEqual(parsed.presets, [valid])
  })

  it("caps stored entries at the preset limit", () => {
    const many = Array.from({ length: MAX_PROMPT_PRESETS + 5 }, (_, index) => makePreset(index))
    const parsed = parseStoredPromptPresets(JSON.stringify(many))
    assert.equal(parsed.unreadable, false)
    assert.equal(parsed.presets.length, MAX_PROMPT_PRESETS)
    const storage = memoryStorage()
    assert.equal(persistPromptPresets(storage, many), true)
    const stored = JSON.parse(storage.values.get(PROMPT_PRESET_STORAGE_KEY) ?? "[]") as unknown[]
    assert.equal(stored.length, MAX_PROMPT_PRESETS)
  })
})

describe("prompt preset editor wiring", () => {
  it("renders preset controls that only fill the editor when loading", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "components", "PromptInput.tsx"), "utf8")
    for (const token of [
      "readPromptPresets",
      "persistPromptPresets",
      "addPromptPreset",
      "renamePromptPreset",
      "deletePromptPreset",
      "onPromptChange(preset.prompt)",
      "aria-label={`Load preset ${preset.name}`}",
      "aria-label={`Rename preset ${preset.name}`}",
      "aria-label={`Delete preset ${preset.name}`}",
      "aria-label={`Confirm delete preset ${preset.name}`}",
      "maxLength={MAX_PRESET_PROMPT_LENGTH}",
      "role=\"alert\"",
      "role=\"status\"",
    ]) {
      assert.ok(source.includes(token), `PromptInput.tsx is missing ${token}`)
    }
    const loadHandler = source.slice(source.indexOf("function handleLoadPreset"), source.indexOf("function startRename"))
    assert.ok(loadHandler.includes("onPromptChange(preset.prompt)"))
    assert.equal(loadHandler.includes("onCompare"), false)
    assert.equal(loadHandler.includes("onModelChange"), false)
    assert.equal(loadHandler.includes("selectedModels"), false)
  })
})
