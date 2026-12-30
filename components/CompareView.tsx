"use client"

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react"
import { PromptInput } from "@/components/PromptInput"
import { ModelPane } from "@/components/ModelPane"
import { Scorecard } from "@/components/Scorecard"
import { ScoringWeightsPanel } from "@/components/ScoringWeightsPanel"
import { WinnerBar } from "@/components/WinnerBar"
import { BenchmarkLibrary } from "@/components/BenchmarkLibrary"
import { LOCAL_MODELS, DEFAULT_LOCAL_PAIR, type LocalModel } from "@/lib/local-models"
import {
  areEqualWeights,
  DEFAULT_SCORE_WEIGHTS,
  emptyScore,
  resolveScoreWeights,
  sanitizeSavedRunWeights,
  validateScoreWeights,
} from "@/lib/scoring"
import { applyImportedRunToHistory, createRunExportPayload, prependSavedRun, validateImportFileSize } from "@/lib/run-transfer"
import { formatRunTiming } from "@/lib/run-timing"
import { HISTORY_PAGE_SIZE, getNextHistoryCount, getVisibleHistoryCount } from "@/lib/history-display"
import { createComparisonRunner, type CompareEngine, type ComparisonEvent, type ComparisonStage, type ComparisonRunner } from "@/lib/compare-run"
import type { SavedRun, ScoreEntry, ScoreWeights } from "@/lib/types"

const HISTORY_KEY = "ai-benchmark:run-history:v1"
const MAX_RUNS = 30

async function createLocalEngine(modelIds: [string, string], onProgress: (message: string) => void): Promise<CompareEngine> {
  const { CreateMLCEngine } = await import("@mlc-ai/web-llm")
  const engine = await CreateMLCEngine(modelIds, {
    initProgressCallback: (report) => {
      const percentage = typeof report.progress === "number" ? Math.round(report.progress * 100) : 0
      onProgress(report.text || "Preparing model assets " + percentage + "%")
    },
  })
  return engine as unknown as CompareEngine
}

function readHistory(): { runs: SavedRun[]; unreadable: boolean } {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY)
    if (raw === null) return { runs: [], unreadable: false }
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return { runs: [], unreadable: true }
    const runs = value
      .filter((run): run is SavedRun => Boolean(run && typeof run.id === "string" && typeof run.prompt === "string" && Array.isArray(run.selectedModels) && run.responses && typeof run.responses === "object"))
      .slice(0, MAX_RUNS)
      .map((run) => sanitizeSavedRunWeights(run))
    return { runs, unreadable: false }
  } catch {
    return { runs: [], unreadable: true }
  }
}

function persistHistory(next: SavedRun[]): boolean {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
    return true
  } catch {
    return false
  }
}

function saveHistory(run: SavedRun, fallbackHistory: readonly SavedRun[]): { runs: SavedRun[]; persisted: boolean } {
  const stored = readHistory()
  const base = stored.unreadable ? fallbackHistory : stored.runs
  const next = prependSavedRun(base, run, MAX_RUNS)
  return { runs: next, persisted: !stored.unreadable && persistHistory(next) }
}

function getModel(id: string, modelLabels?: Record<string, string>): LocalModel {
  const local = LOCAL_MODELS.find((model) => model.id === id)
  const savedLabel = modelLabels?.[id]
  if (local) return savedLabel ? { ...local, label: savedLabel } : local
  return {
    id,
    label: savedLabel || id + " (saved run)",
    size: "Historical",
    description: "Saved from an earlier version",
  }
}

export function CompareView() {
  const [prompt, setPrompt] = useState("Explain the difference between concurrency and parallelism with a practical example.")
  const [selectedModels, setSelectedModels] = useState<[string, string]>(DEFAULT_LOCAL_PAIR)
  const [responses, setResponses] = useState<Record<string, string>>({})
  const [scores, setScores] = useState<Record<string, ScoreEntry>>({})
  const [weights, setWeights] = useState<ScoreWeights | null>(() => ({ ...DEFAULT_SCORE_WEIGHTS }))
  const [weightsResetSignal, setWeightsResetSignal] = useState(0)
  const [progress, setProgress] = useState<Record<string, string>>({})
  const [history, setHistory] = useState<SavedRun[]>([])
  const [visibleHistoryCount, setVisibleHistoryCount] = useState(HISTORY_PAGE_SIZE)
  const [isStreaming, setIsStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [runStage, setRunStage] = useState<ComparisonStage | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [deviceReady, setDeviceReady] = useState<boolean | null>(null)
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [activeModelLabels, setActiveModelLabels] = useState<Record<string, string>>({})
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const importRevision = useRef(0)
  const historyRef = useRef<SavedRun[]>([])
  const runnerRef = useRef<ComparisonRunner | null>(null)

  useEffect(() => {
    const initial = readHistory()
    historyRef.current = initial.runs
    setHistory(initial.runs)
    if (initial.unreadable) {
      setError("Saved run history could not be read from browser storage.")
    }
    let cancelled = false
    async function checkDevice() {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu
      if (!gpu) {
        if (!cancelled) setDeviceReady(false)
        return
      }
      try {
        const adapter = await gpu.requestAdapter()
        if (!cancelled) setDeviceReady(Boolean(adapter))
      } catch {
        if (!cancelled) setDeviceReady(false)
      }
    }
    void checkDevice()
    return () => {
      cancelled = true
      importRevision.current += 1
      void runnerRef.current?.dispose()
    }
  }, [])

  const models = selectedModels.map((id) => getModel(id, activeModelLabels))
  const canExport = selectedModels.some((id) => Boolean(responses[id]))

  const handleRunEvent = useCallback((event: ComparisonEvent) => {
    if (event.type === "stage") {
      if (event.stage === "initializing" || event.stage === "generating") {
        setRunStage(event.stage)
        return
      }
      setRunStage(null)
      setIsStreaming(false)
      setProgress({})
      if (event.stage === "cancelled") {
        setNotice("Comparison cancelled. Responses already generated stay on screen, but this run was not saved to history.")
      }
      return
    }
    if (event.type === "progress") {
      setProgress((current) => ({ ...current, [event.modelId]: event.message }))
      return
    }
    if (event.type === "response") {
      setResponses((current) => ({ ...current, [event.modelId]: event.content }))
      return
    }
    if (event.type === "completed") {
      setActiveRunId(event.run.id)
      const saved = saveHistory(event.run, historyRef.current)
      historyRef.current = saved.runs
      setHistory(saved.runs)
      if (!saved.persisted) {
        setError("Comparison completed for this session but could not be saved in browser storage.")
      }
      return
    }
    setError(event.message)
  }, [])

  const handleModelChange = (slot: 0 | 1, modelId: string) => {
    importRevision.current += 1
    setSelectedModels((current) => {
      const next = [...current] as [string, string]
      next[slot] = modelId
      return next
    })
    setResponses({})
    setScores({})
    setActiveRunId(null)
    setActiveModelLabels({})
    setNotice(null)
  }

  const handleCompare = useCallback(() => {
    if (!prompt.trim() || isStreaming) return
    setError(null)
    if (weights === null) {
      setError("Fix invalid scoring weights before starting a new comparison.")
      return
    }
    if (!selectedModels.every((id) => LOCAL_MODELS.some((model) => model.id === id))) {
      setError("This restored run uses historical hosted or simulated model IDs. Choose two current local models before starting a new comparison.")
      return
    }
    if (selectedModels[0] === selectedModels[1]) {
      setError("Choose two different local models.")
      return
    }
    if (deviceReady === false) {
      setError("WebGPU is unavailable. Use a supported browser and device with WebGPU enabled, then check your browser's GPU settings.")
      return
    }
    if (deviceReady === null) {
      setError("Checking WebGPU support. Try again in a moment.")
      return
    }

    importRevision.current += 1
    setNotice(null)
    setIsStreaming(true)
    setRunStage("initializing")
    setResponses({})
    setScores({})
    setProgress({})
    setActiveRunId(null)
    setActiveModelLabels({})
    if (!runnerRef.current) {
      runnerRef.current = createComparisonRunner({ createEngine: createLocalEngine, emit: handleRunEvent })
    }
    void runnerRef.current.start({ models: selectedModels, prompt, weights })
  }, [prompt, selectedModels, isStreaming, deviceReady, weights, handleRunEvent])

  function stopGeneration() {
    runnerRef.current?.cancel()
  }

  function updateActiveRun(changes: Pick<SavedRun, "scores"> | Required<Pick<SavedRun, "weights">>) {
    if (!activeRunId) return
    const run = historyRef.current.find((item) => item.id === activeRunId)
    if (!run) return
    const saved = saveHistory({ ...run, ...changes }, historyRef.current)
    historyRef.current = saved.runs
    setHistory(saved.runs)
    if (!saved.persisted) setError("This change could not be saved in browser storage.")
  }

  function handleScore(modelId: string, field: keyof ScoreEntry, value: number) {
    const nextScores = { ...scores, [modelId]: { ...emptyScore(), ...(scores[modelId] ?? {}), [field]: value } }
    setScores(nextScores)
    updateActiveRun({ scores: nextScores })
  }

  function handleWeightsChange(nextWeights: ScoreWeights | null) {
    setWeights(nextWeights)
    if (nextWeights) updateActiveRun({ weights: nextWeights })
  }

  function restoreRun(run: SavedRun) {
    importRevision.current += 1
    setPrompt(run.prompt)
    setSelectedModels(run.selectedModels)
    setResponses(run.responses)
    setScores(run.scores || {})
    setWeights(resolveScoreWeights(run.weights))
    setWeightsResetSignal((current) => current + 1)
    setActiveRunId(run.id)
    setActiveModelLabels(run.modelLabels || {})
    setError(null)
    setNotice(null)
  }

  function exportRun() {
    if (weights === null) {
      setError("Fix invalid scoring weights before exporting this run.")
      return
    }
    const validated = validateScoreWeights(weights)
    if (!validated.valid) {
      setError(validated.error)
      return
    }
    const activeRun = historyRef.current.find(run => run.id === activeRunId)
    const payload = createRunExportPayload({
      prompt,
      models,
      responses,
      scores,
      weights: validated.weights,
      createdAt: activeRun?.createdAt,
      durationMs: activeRun?.durationMs,
      initializationDurationMs: activeRun?.initializationDurationMs,
    })
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }))
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = "ai-benchmark-local-run.json"
    anchor.click()
    URL.revokeObjectURL(url)
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file || isStreaming || runnerRef.current?.isActive()) return
    const revision = ++importRevision.current
    const size = validateImportFileSize(file.size)
    if (!size.ok) {
      setError(size.error)
      return
    }

    let text: string
    try {
      text = await file.text()
    } catch {
      if (revision === importRevision.current) setError("Could not read the selected JSON file.")
      return
    }
    if (revision !== importRevision.current || runnerRef.current?.isActive()) return
    const stored = readHistory()
    if (stored.unreadable) {
      setError("Import cancelled because saved history could not be read.")
      return
    }
    const result = applyImportedRunToHistory(text, stored.runs, { byteLength: file.size, maxRuns: MAX_RUNS })
    if (!result.ok) {
      setError(result.error)
      return
    }
    if (!persistHistory(result.history)) {
      setError("Could not save this import. Check the available browser storage.")
      return
    }
    historyRef.current = result.history
    setHistory(result.history)
    restoreRun(result.run)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-slate-950/60 px-4 py-3">
        <div><p className="text-sm font-medium text-slate-100">Local inference runtime</p><p className="mt-1 text-xs text-slate-500">WebLLM · WebGPU · no API credentials</p></div>
        <span className={"rounded-full px-3 py-1.5 text-[11px] font-medium " + (deviceReady === true ? "bg-emerald-300/10 text-emerald-200" : deviceReady === false ? "bg-red-300/10 text-red-200" : "bg-amber-300/10 text-amber-200")}>{deviceReady === true ? "WebGPU available" : deviceReady === false ? "WebGPU unavailable" : "Checking device"}</span>
      </div>
      {deviceReady === false ? <div role="alert" className="rounded-xl border border-red-300/20 bg-red-300/[0.05] p-4 text-sm text-red-200">This browser or device does not expose a WebGPU adapter. Use a current WebGPU-compatible browser on supported hardware. No remote inference fallback is used.</div> : null}
      {error ? <div role="alert" className="rounded-xl border border-red-300/20 bg-red-300/[0.05] p-3 text-sm text-red-200">{error}</div> : null}
      {notice ? <div role="status" className="rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-3 text-sm text-amber-100">{notice}</div> : null}
      <PromptInput prompt={prompt} selectedModels={selectedModels} models={LOCAL_MODELS} isStreaming={isStreaming} onPromptChange={setPrompt} onModelChange={handleModelChange} onCompare={handleCompare} />
      {isStreaming ? <div className="flex flex-col gap-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] px-4 py-3 sm:flex-row sm:items-center sm:justify-between"><p className="text-xs text-amber-100">{runStage === "initializing" ? "Setting up local models on this device." : "Generating responses from both models."} Cancel stops both models; responses already shown stay on screen and the run is not saved.</p><button type="button" onClick={stopGeneration} className="h-10 shrink-0 rounded-xl border border-red-300/20 bg-red-300/[0.06] px-4 text-sm font-medium text-red-200">Cancel comparison</button></div> : null}
      <div className="grid gap-4 xl:grid-cols-2">
        {models.map((model) => <ModelPane key={model.id} model={model} response={responses[model.id] || ""} isStreaming={isStreaming && Boolean(progress[model.id])} progress={progress[model.id] || ""} />)}
      </div>
      <ScoringWeightsPanel key={weightsResetSignal} weights={weights} disabled={isStreaming} onChange={handleWeightsChange} />
      <div className="grid gap-4 xl:grid-cols-2">
        {models.map((model) => <Scorecard key={model.id} modelId={model.id} modelLabel={model.label} modelColor={model.id === selectedModels[0] ? "#71e0c1" : "#a99cff"} score={scores[model.id]} weights={weights} disabled={!responses[model.id] || isStreaming} onScore={handleScore} />)}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <input ref={fileInputRef} type="file" hidden accept="application/json,.json" disabled={isStreaming} onChange={(event) => void handleImportFile(event)} />
        <button type="button" onClick={() => fileInputRef.current?.click()} disabled={isStreaming} className="rounded-xl border border-white/10 px-4 py-2 text-sm text-slate-200 hover:bg-white/[0.05] disabled:opacity-40">Import run JSON</button>
        {canExport ? <button type="button" onClick={exportRun} disabled={weights === null} className="rounded-xl border border-white/10 px-4 py-2 text-sm text-slate-200 hover:bg-white/[0.05] disabled:opacity-40">Export run as JSON</button> : null}
      </div>
      <WinnerBar models={models.map((model) => ({ ...model, personality: "local", color: model.id === selectedModels[0] ? "#71e0c1" : "#a99cff" }))} scores={scores} weights={weights} />
      <section className="studio-panel space-y-3">
        <div><h2 className="text-sm font-semibold text-slate-200">Recent run history</h2><p className="mt-1 text-xs text-slate-500">Up to 30 runs are saved in this browser. Durations separate response generation from model setup. Older hosted and simulated runs remain restorable but are not selectable for new inference.</p></div>
        {history.length ? <div id="run-history-list" className="space-y-2">{history.slice(0, getVisibleHistoryCount(visibleHistoryCount, history.length)).map((run) => {
          const runWeights = resolveScoreWeights(run.weights)
          const hasCustomWeights = !areEqualWeights(runWeights)
          return <div key={run.id} className="flex flex-col gap-2 rounded-xl border border-white/[0.08] p-3 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="truncate text-sm text-slate-200">{run.prompt}</p><p className="mt-1 text-xs text-slate-500">{new Date(run.createdAt).toLocaleString()} · {formatRunTiming(run.durationMs, run.initializationDurationMs)}{hasCustomWeights ? " · Custom weights" : ""}{run.importedAt ? " · Imported" : ""}</p></div><button type="button" onClick={() => restoreRun(run)} disabled={isStreaming} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200 disabled:opacity-40">Restore run</button></div>
        })}</div> : <p className="text-sm text-slate-500">No saved runs yet. Complete a comparison or import a JSON run to start a local history.</p>}
        {history.length > HISTORY_PAGE_SIZE ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">{getVisibleHistoryCount(visibleHistoryCount, history.length)} of {history.length} saved runs shown</p>
            {getVisibleHistoryCount(visibleHistoryCount, history.length) < history.length ? (
              <button type="button" onClick={() => setVisibleHistoryCount((current) => getNextHistoryCount(current, history.length))} aria-controls="run-history-list" className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200">Show more runs</button>
            ) : null}
            {getVisibleHistoryCount(visibleHistoryCount, history.length) > HISTORY_PAGE_SIZE ? (
              <button type="button" onClick={() => setVisibleHistoryCount(HISTORY_PAGE_SIZE)} aria-controls="run-history-list" className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-200">Show fewer runs</button>
            ) : null}
          </div>
        ) : null}
      </section>
      <BenchmarkLibrary />
    </div>
  )
}
