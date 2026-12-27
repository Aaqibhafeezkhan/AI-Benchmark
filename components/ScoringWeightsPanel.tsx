"use client"

import { useState } from "react"
import {
  DEFAULT_SCORE_WEIGHTS,
  isDefaultScoreWeights,
  parseScoreWeightDrafts,
  validateScoreWeights,
} from "@/lib/scoring"
import type { ScoreCriterion, ScoreWeights } from "@/lib/types"

interface ScoringWeightsPanelProps {
  weights: ScoreWeights | null
  disabled?: boolean
  onChange: (weights: ScoreWeights | null) => void
}

const criteriaConfig: { key: ScoreCriterion; label: string; detail: string }[] = [
  { key: "accuracy", label: "Accuracy", detail: "Correctness and completeness" },
  { key: "tone", label: "Clarity", detail: "Clarity, structure, and usefulness" },
  { key: "speed", label: "Speed", detail: "Perceived response speed" },
]

function toDrafts(weights: ScoreWeights): Record<ScoreCriterion, string> {
  return {
    accuracy: String(weights.accuracy),
    tone: String(weights.tone),
    speed: String(weights.speed),
  }
}

export function ScoringWeightsPanel({
  weights,
  disabled = false,
  onChange,
}: ScoringWeightsPanelProps) {
  const [drafts, setDrafts] = useState<Record<ScoreCriterion, string>>(() =>
    toDrafts(weights ?? DEFAULT_SCORE_WEIGHTS)
  )
  const [validationError, setValidationError] = useState<string | null>(null)
  const validated = weights === null ? null : validateScoreWeights(weights)
  const activeNormalized = validated && validated.valid ? validated.normalizedWeights : null
  const isDefault = weights !== null && isDefaultScoreWeights(weights)

  function handleDraftChange(key: ScoreCriterion, rawValue: string) {
    const nextDrafts = { ...drafts, [key]: rawValue }
    setDrafts(nextDrafts)

    const result = parseScoreWeightDrafts(nextDrafts)
    if (!result.valid) {
      setValidationError(result.error)
      onChange(null)
      return
    }

    setValidationError(null)
    onChange(result.weights)
  }

  function handleReset() {
    const defaults: ScoreWeights = { ...DEFAULT_SCORE_WEIGHTS }
    setDrafts(toDrafts(defaults))
    setValidationError(null)
    onChange(defaults)
  }

  return (
    <section className="studio-panel space-y-4" aria-labelledby="scoring-weights-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Scoring weights</p>
          <h2 id="scoring-weights-heading" className="mt-1 text-sm font-semibold text-slate-100">
            Configure manual criterion emphasis
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Manual scores are normalized to a 0-10 weighted scale. Set a criterion weight to 0 to exclude it.
          </p>
        </div>
        <button
          type="button"
          onClick={handleReset}
          disabled={disabled || (isDefault && validationError === null)}
          className="rounded-xl border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/[0.05] disabled:opacity-40"
        >
          Reset to equal weights
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {criteriaConfig.map(({ key, label, detail }) => {
          const sharePercent = activeNormalized ? Math.round(activeNormalized[key] * 100) : null
          const excluded = weights !== null && weights[key] === 0
          return (
            <div key={key} className="rounded-xl border border-white/[0.08] bg-slate-950/50 p-3">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={"score-weight-" + key} className="text-xs font-medium text-slate-200">
                  {label}
                </label>
                <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium tabular-nums text-slate-400">
                  {sharePercent === null ? "—" : excluded ? "0% · excluded" : sharePercent + "%"}
                </span>
              </div>
              <input
                id={"score-weight-" + key}
                type="text"
                inputMode="decimal"
                value={drafts[key]}
                disabled={disabled}
                onChange={(event) => handleDraftChange(key, event.target.value)}
                aria-label={label + " weight"}
                aria-invalid={validationError !== null}
                className="field-surface mt-2 h-9 w-full rounded-lg border border-white/10 bg-slate-900 px-3 text-sm tabular-nums text-slate-100 disabled:opacity-50"
              />
              <p className="mt-1.5 text-[10px] text-slate-500">{detail}</p>
            </div>
          )
        })}
      </div>
      {validationError ? (
        <div role="alert" className="rounded-xl border border-red-300/20 bg-red-300/[0.05] px-3 py-2 text-xs text-red-200">
          {validationError}
        </div>
      ) : null}
    </section>
  )
}
