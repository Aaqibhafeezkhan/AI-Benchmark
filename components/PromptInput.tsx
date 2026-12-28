"use client"

import { useEffect, useState, type FormEvent } from "react"
import type { LocalModel } from "@/lib/local-models"
import {
  addPromptPreset,
  deletePromptPreset,
  MAX_PRESET_NAME_LENGTH,
  MAX_PRESET_PROMPT_LENGTH,
  MAX_PROMPT_PRESETS,
  persistPromptPresets,
  readPromptPresets,
  renamePromptPreset,
  type PromptPreset,
  type PresetStorage,
} from "@/lib/prompt-presets"

interface PromptInputProps {
  prompt: string
  selectedModels: [string, string]
  models: LocalModel[]
  isStreaming: boolean
  onPromptChange: (value: string) => void
  onModelChange: (slot: 0 | 1, modelId: string) => void
  onCompare: () => void
}

function getStorage(): PresetStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

export function PromptInput({ prompt, selectedModels, models, isStreaming, onPromptChange, onModelChange, onCompare }: PromptInputProps) {
  const [presets, setPresets] = useState<PromptPreset[]>([])
  const [presetName, setPresetName] = useState("")
  const [presetStatus, setPresetStatus] = useState("")
  const [presetError, setPresetError] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  useEffect(() => {
    const stored = readPromptPresets(getStorage())
    setPresets(stored.presets)
    if (stored.unreadable) setPresetError("Saved prompt presets could not be read from browser storage.")
  }, [])

  function applyPresets(next: PromptPreset[], message: string): boolean {
    if (!persistPromptPresets(getStorage(), next)) {
      setPresetError("Could not save presets because browser storage is unavailable.")
      setPresetStatus("")
      return false
    }
    setPresets(next)
    setPresetError(null)
    setPresetStatus(message)
    return true
  }

  function handleSavePreset() {
    const result = addPromptPreset(presets, { name: presetName, prompt })
    if (!result.ok) {
      setPresetError(result.error)
      setPresetStatus("")
      return
    }
    if (!applyPresets(result.presets, `Saved preset "${result.preset.name}".`)) return
    setPresetName("")
  }

  function handleLoadPreset(preset: PromptPreset) {
    onPromptChange(preset.prompt)
    setPresetError(null)
    setPresetStatus(`Loaded preset "${preset.name}" into the prompt editor.`)
    setRenamingId(null)
    setRenameValue("")
    setConfirmDeleteId(null)
  }

  function startRename(preset: PromptPreset) {
    setRenamingId(preset.id)
    setRenameValue(preset.name)
    setConfirmDeleteId(null)
    setPresetError(null)
  }

  function cancelRename() {
    setRenamingId(null)
    setRenameValue("")
  }

  function handleRenameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!renamingId) return
    const result = renamePromptPreset(presets, renamingId, renameValue)
    if (!result.ok) {
      setPresetError(result.error)
      setPresetStatus("")
      return
    }
    if (!applyPresets(result.presets, `Renamed preset to "${result.preset.name}".`)) return
    setRenamingId(null)
    setRenameValue("")
  }

  function handleDeletePreset(id: string) {
    const result = deletePromptPreset(presets, id)
    if (!result.ok) {
      setPresetError(result.error)
      setPresetStatus("")
      return
    }
    if (!applyPresets(result.presets, "Deleted preset.")) return
    if (renamingId === id) cancelRename()
    setConfirmDeleteId(null)
  }

  return (
    <section className="studio-panel space-y-5" aria-labelledby="comparison-setup">
      <div>
        <p className="eyebrow">01 / Comparison workspace</p>
        <h2 id="comparison-setup" className="mt-2 text-xl font-semibold text-white">Choose two local models</h2>
        <p className="mt-1 text-sm leading-6 text-slate-400">Both models receive the same prompt. Inference runs in your browser using WebGPU.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1].map((slot) => {
          const index = slot as 0 | 1
          return (
            <label key={slot} className="space-y-2 text-xs font-medium text-slate-300">
              <span>{index === 0 ? "Model A" : "Model B"}</span>
              <select value={selectedModels[index]} onChange={(event) => onModelChange(index, event.target.value)} disabled={isStreaming} className="field-surface h-11 w-full rounded-xl border border-white/10 bg-slate-900 px-3 text-sm text-slate-100">
                {!models.some((model) => model.id === selectedModels[index]) ? <option value={selectedModels[index]} disabled>{selectedModels[index]} (saved run only)</option> : null}
                {models.map((model) => <option key={model.id} value={model.id} disabled={model.id === selectedModels[index === 0 ? 1 : 0]}>{model.label} · {model.size}</option>)}
              </select>
            </label>
          )
        })}
      </div>
      <label htmlFor="benchmark-prompt" className="block text-sm font-medium text-slate-200">Prompt</label>
      <textarea id="benchmark-prompt" value={prompt} onChange={(event) => onPromptChange(event.target.value)} disabled={isStreaming} maxLength={MAX_PRESET_PROMPT_LENGTH} rows={7} placeholder="Enter a prompt for both models..." className="field-surface min-h-40 w-full resize-y rounded-xl border border-white/10 bg-slate-950/70 p-4 text-sm leading-6 text-slate-100 placeholder:text-slate-600" />
      <div className="rounded-2xl border border-white/[0.08] bg-slate-950/40 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label htmlFor="preset-name" className="flex-1 space-y-2 text-xs font-medium text-slate-300">
            <span>Preset name</span>
            <input id="preset-name" type="text" value={presetName} onChange={(event) => setPresetName(event.target.value)} disabled={isStreaming} maxLength={MAX_PRESET_NAME_LENGTH} placeholder="Name this prompt" className="field-surface h-10 w-full rounded-xl border border-white/10 bg-slate-950/70 px-3 text-sm text-slate-100 placeholder:text-slate-600" />
          </label>
          <button type="button" onClick={handleSavePreset} disabled={isStreaming || !presetName.trim() || !prompt.trim()} className="h-10 rounded-xl border border-white/10 px-4 text-sm text-slate-200 hover:bg-white/[0.05] disabled:opacity-40">Save preset</button>
        </div>
        <p className="mt-2 text-xs text-slate-500">Prompt presets stay in this browser only. Up to {MAX_PROMPT_PRESETS} presets, {MAX_PRESET_NAME_LENGTH}-character names.</p>
        {presetError ? <p role="alert" className="mt-2 text-xs text-red-200">{presetError}</p> : null}
        {presetStatus ? <p role="status" aria-live="polite" className="mt-2 text-xs text-teal-200">{presetStatus}</p> : null}
        {presets.length ? (
          <ul aria-label="Saved prompt presets" className="mt-3 space-y-2">
            {presets.map((preset) => (
              <li key={preset.id} className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-slate-950/55 p-3 sm:flex-row sm:items-center sm:justify-between">
                {renamingId === preset.id ? (
                  <form onSubmit={handleRenameSubmit} className="flex flex-1 flex-wrap items-center gap-2">
                    <input type="text" value={renameValue} onChange={(event) => setRenameValue(event.target.value)} disabled={isStreaming} maxLength={MAX_PRESET_NAME_LENGTH} aria-label={`New name for preset ${preset.name}`} className="field-surface h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-950/70 px-3 text-xs text-slate-100" />
                    <button type="submit" disabled={isStreaming || !renameValue.trim()} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 hover:bg-white/[0.05] disabled:opacity-40">Save name</button>
                    <button type="button" onClick={cancelRename} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 hover:bg-white/[0.05]">Cancel</button>
                  </form>
                ) : (
                  <>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-slate-200">{preset.name}</p>
                      <p className="mt-1 truncate text-[11px] text-slate-500">{preset.prompt}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => handleLoadPreset(preset)} disabled={isStreaming} aria-label={`Load preset ${preset.name}`} className="rounded-lg border border-teal-300/25 bg-teal-300/[0.06] px-3 py-2 text-xs text-teal-200 hover:bg-teal-300/[0.12] disabled:opacity-40">Load</button>
                      <button type="button" onClick={() => startRename(preset)} disabled={isStreaming} aria-label={`Rename preset ${preset.name}`} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 hover:bg-white/[0.05] disabled:opacity-40">Rename</button>
                      {confirmDeleteId === preset.id ? (
                        <>
                          <span className="text-xs text-slate-400">Delete this preset?</span>
                          <button type="button" onClick={() => handleDeletePreset(preset.id)} disabled={isStreaming} aria-label={`Confirm delete preset ${preset.name}`} className="rounded-lg border border-red-300/25 bg-red-300/[0.06] px-3 py-2 text-xs text-red-200 hover:bg-red-300/[0.12] disabled:opacity-40">Confirm delete</button>
                          <button type="button" onClick={() => setConfirmDeleteId(null)} aria-label={`Cancel deleting preset ${preset.name}`} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 hover:bg-white/[0.05]">Cancel</button>
                        </>
                      ) : (
                        <button type="button" onClick={() => setConfirmDeleteId(preset.id)} disabled={isStreaming} aria-label={`Delete preset ${preset.name}`} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 hover:bg-white/[0.05] disabled:opacity-40">Delete</button>
                      )}
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-slate-500">No saved presets yet. Name this prompt and save it to reuse it later.</p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-slate-500">{prompt.length.toLocaleString()} / 4,000 characters · First use downloads model weights</span>
        <button type="button" onClick={onCompare} disabled={isStreaming || !prompt.trim()} className="h-11 rounded-xl bg-teal-300 px-5 text-sm font-semibold text-slate-950 hover:bg-teal-200 disabled:opacity-50">{isStreaming ? "Generating..." : "Load models & compare"}</button>
      </div>
    </section>
  )
}
