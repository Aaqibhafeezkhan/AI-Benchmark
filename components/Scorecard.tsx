"use client"

import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card"
import { Slider } from "@/components/ui/slider"
import { Separator } from "@/components/ui/separator"
import {
  areEqualWeights,
  calculateWeightedScore,
  formatWeightedScore,
  SCORE_CRITERIA,
  SCORE_RANGE,
  validateScoreWeights,
} from "@/lib/scoring"
import type { ScoreEntry, ScoreWeights } from "@/lib/types"

interface ScorecardProps {
  modelId: string
  modelLabel: string
  modelColor: string
  score: ScoreEntry | undefined
  weights?: ScoreWeights | null
  disabled: boolean
  onScore: (modelId: string, field: keyof ScoreEntry, value: number) => void
}

const fields: { key: keyof ScoreEntry; label: string; detail: string }[] = [
  { key: "accuracy", label: "Accuracy", detail: "Correctness and completeness" },
  { key: "tone", label: "Clarity", detail: "Clarity, structure, and usefulness" },
  { key: "speed", label: "Speed", detail: "Perceived response speed" },
]

export function Scorecard({ modelId, modelLabel, modelColor, score, weights, disabled, onScore }: ScorecardProps) {
  const validated = validateScoreWeights(weights)
  const activeWeights = validated.valid ? validated.weights : null
  const normalizedWeights = validated.valid ? validated.normalizedWeights : null
  const equalWeights = activeWeights !== null && areEqualWeights(activeWeights)
  const hasExcludedCriterion =
    activeWeights !== null && SCORE_CRITERIA.some((criterion) => activeWeights[criterion] === 0)
  const weightedScore = activeWeights === null ? null : calculateWeightedScore(score, activeWeights)

  const getScoreColor = (value: number) => {
    if (value < 4) return "text-rose-300"
    if (value <= 6) return "text-amber-200"
    return "text-emerald-200"
  }

  return (
    <Card className="min-w-0 flex-1 border-white/[0.08] bg-slate-950/55 shadow-none">
      <CardHeader className="pb-3">
        <p className="eyebrow">Manual evaluation</p>
        <CardTitle className="mt-2 truncate text-sm font-semibold text-slate-100">{modelLabel}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {fields.map(({ key, label, detail }) => {
          const criterionWeight = activeWeights ? activeWeights[key] : null
          const sharePercent = normalizedWeights ? Math.round(normalizedWeights[key] * 100) : null
          const excluded = criterionWeight === 0
          return (
            <div key={key} className={"space-y-2" + (excluded ? " opacity-60" : "")}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-sm font-medium text-slate-200" htmlFor={modelId + "-" + key}>{label}</label>
                    {excluded ? (
                      <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-slate-400">Weight 0 · excluded</span>
                    ) : sharePercent !== null && !equalWeights ? (
                      <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[10px] tabular-nums text-slate-400">{sharePercent}% weight</span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[10px] text-slate-600">{detail}</p>
                </div>
                <span className="rounded-lg border border-white/[0.07] bg-white/[0.03] px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-200">
                  {score?.[key] ?? "—"}<span className="ml-0.5 text-[10px] text-slate-600">/10</span>
                </span>
              </div>
              <Slider
                id={modelId + "-" + key}
                min={SCORE_RANGE.min}
                max={SCORE_RANGE.max}
                step={1}
                value={[score?.[key] ?? 5]}
                disabled={disabled}
                onValueChange={([value]) => onScore(modelId, key, value)}
                aria-label={modelLabel + " " + label + " score"}
                style={{ "--slider-color": modelColor } as React.CSSProperties}
              />
            </div>
          )
        })}
        <Separator className="bg-white/[0.08]" />
        <div className="flex items-end justify-between">
          <div>
            <span className="text-xs font-medium text-slate-400">{equalWeights ? "Average score" : "Weighted score"}</span>
            <p className="mt-1 text-[10px] text-slate-600">
              {activeWeights === null
                ? "Fix scoring weights to calculate score"
                : hasExcludedCriterion
                  ? "All weighted dimensions required · 0-10 scale"
                  : "All three dimensions required · 0-10 scale"}
            </p>
          </div>
          <div className="flex items-baseline gap-1">
            <span className={"font-mono text-3xl font-semibold " + (disabled || weightedScore === null ? "text-slate-600" : getScoreColor(weightedScore))}>
              {disabled || weightedScore === null ? "—" : formatWeightedScore(weightedScore)}
            </span>
            <span className="text-xs text-slate-500">/10</span>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
