"use client"

import { useState } from "react"
import { formatRunTiming } from "@/lib/run-timing"
import { compareSavedRuns } from "@/lib/saved-run-comparison"
import type { SavedRun } from "@/lib/types"

interface SavedRunComparisonProps {
  runs: readonly SavedRun[]
}

export function SavedRunComparison({ runs }: SavedRunComparisonProps) {
  const [firstId, setFirstId] = useState("")
  const [secondId, setSecondId] = useState("")

  if (runs.length < 2) {
    return (
      <section className="studio-panel space-y-2" aria-labelledby="saved-run-comparison-heading">
        <h2 id="saved-run-comparison-heading" className="text-sm font-semibold text-slate-200">Compare saved runs</h2>
        <p className="text-xs text-slate-500">Save at least two runs to compare their prompts, responses, timings and manual scores.</p>
      </section>
    )
  }

  const firstRun = runs.find(run => run.id === firstId) ?? runs[0]
  const secondRun = runs.find(run => run.id === secondId && run.id !== firstRun.id)
    ?? runs.find(run => run.id !== firstRun.id)
    ?? runs[1]
  const snapshots = compareSavedRuns(firstRun, secondRun)

  return (
    <section className="studio-panel space-y-4" aria-labelledby="saved-run-comparison-heading">
      <div>
        <h2 id="saved-run-comparison-heading" className="text-sm font-semibold text-slate-200">Compare saved runs</h2>
        <p className="mt-1 text-xs text-slate-500">Choose two saved runs. Each run keeps its own model pair, prompt, responses and scores.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs text-slate-400">
          First run
          <select value={firstRun.id} onChange={event => setFirstId(event.target.value)} className="field-surface w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-slate-200">
            {runs.map(run => <option key={run.id} value={run.id}>{new Date(run.createdAt).toLocaleString()} · {run.prompt.slice(0, 64)}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-xs text-slate-400">
          Second run
          <select value={secondRun.id} onChange={event => setSecondId(event.target.value)} className="field-surface w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-slate-200">
            {runs.filter(run => run.id !== firstRun.id).map(run => <option key={run.id} value={run.id}>{new Date(run.createdAt).toLocaleString()} · {run.prompt.slice(0, 64)}</option>)}
          </select>
        </label>
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        {snapshots.map((snapshot, index) => (
          <article key={snapshot.runId} className="min-w-0 rounded-xl border border-white/[0.08] p-3">
            <p className="text-xs font-semibold text-slate-200">{index === 0 ? "First run" : "Second run"} · {new Date(snapshot.createdAt).toLocaleString()}</p>
            <p className="mt-1 text-xs text-slate-500">{formatRunTiming(snapshot.durationMs, snapshot.initializationDurationMs)}</p>
            <p className="mt-3 whitespace-pre-wrap break-words text-sm text-slate-300">{snapshot.prompt}</p>
            <div className="mt-3 space-y-3">
              {snapshot.models.map(model => (
                <div key={model.id} className="rounded-lg bg-white/[0.025] p-3">
                  <p className="text-xs font-semibold text-slate-200">{model.label}</p>
                  <p className="mt-1 text-[11px] text-slate-500">Accuracy {model.score?.accuracy ?? "—"} · Clarity {model.score?.tone ?? "—"} · Speed {model.score?.speed ?? "—"}</p>
                  <p className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-5 text-slate-300">{model.response || "No response saved."}</p>
                </div>
              ))}
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
