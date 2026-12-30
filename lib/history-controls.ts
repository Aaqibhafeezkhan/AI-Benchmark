import { getNextHistoryCount, getVisibleHistoryCount } from "./history-display"

export type HistoryClearResult = "cleared" | "cancelled" | "failed"

export function getVisibleHistory<T>(runs: readonly T[], requestedCount: number): T[] {
  return runs.slice(0, getVisibleHistoryCount(requestedCount, runs.length))
}

export function nextVisibleHistoryCount(currentCount: number, totalRuns: number): number {
  return getNextHistoryCount(currentCount, totalRuns)
}

export function clearSavedHistory(options: {
  key: string
  confirm: () => boolean
  removeItem: (key: string) => void
  onCleared: () => void
}): HistoryClearResult {
  let confirmed: boolean
  try {
    confirmed = options.confirm()
  } catch {
    return "failed"
  }
  if (!confirmed) return "cancelled"

  try {
    options.removeItem(options.key)
  } catch {
    return "failed"
  }
  options.onCleared()
  return "cleared"
}
