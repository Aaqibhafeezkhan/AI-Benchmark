"use client"

import { Card, CardContent } from "@/components/ui/card"
import type { ModelConfig, ScoreEntry, ScoreWeights } from "@/lib/types"
import {
  areEqualWeights,
  calculateWeightedScore,
  determineWinner,
  formatWeightedScore,
  validateScoreWeights,
} from "@/lib/scoring"

interface WinnerBarProps {
  models: ModelConfig[]
  scores: Record<string, ScoreEntry>
  weights?: ScoreWeights | null
}

export function WinnerBar({ models, scores, weights }: WinnerBarProps) {
  if (models.length !== 2) return null
  const validated = validateScoreWeights(weights)
  if (!validated.valid) return null
  const activeWeights = validated.weights
  const ids = [models[0].id, models[1].id]
  const result = determineWinner(ids, scores, activeWeights)
  if (result === null) return null
  const firstScore = calculateWeightedScore(scores[ids[0]], activeWeights)
  const secondScore = calculateWeightedScore(scores[ids[1]], activeWeights)
  if (firstScore === null || secondScore === null) return null
  const isDraw = result === "tie"
  const winner = isDraw ? null : models.find((model) => model.id === result) ?? null
  const weightSummary = areEqualWeights(activeWeights)
    ? "Equal weights · normalized 0-10 scale"
    : "Weights: Accuracy " + activeWeights.accuracy + " · Clarity " + activeWeights.tone + " · Speed " + activeWeights.speed + " · 0-10 scale"

  return (
    <Card className="overflow-hidden border-teal-200/15 bg-gradient-to-r from-teal-300/[0.08] via-slate-950/80 to-violet-300/[0.07] shadow-none">
      <CardContent className="flex flex-col gap-4 py-5 text-center sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:text-left" aria-live="polite">
        <div>
          <p className="eyebrow">Comparison result</p>
          {isDraw ? (
            <p className="mt-1 text-lg font-semibold text-white">The scores are tied</p>
          ) : winner ? (
            <p className="mt-1 text-lg font-semibold text-white">{winner.label} leads</p>
          ) : null}
          <p className="mt-1 text-xs text-slate-400">{weightSummary}</p>
        </div>
        <div className="flex items-center justify-center gap-3 font-mono text-2xl font-semibold sm:justify-end">
          <span style={{ color: models[0].color }}>{formatWeightedScore(firstScore)}</span>
          <span className="text-sm text-slate-600">vs</span>
          <span style={{ color: models[1].color }}>{formatWeightedScore(secondScore)}</span>
          <span className="text-[10px] font-sans font-normal text-slate-500">/ 10</span>
        </div>
      </CardContent>
    </Card>
  )
}
