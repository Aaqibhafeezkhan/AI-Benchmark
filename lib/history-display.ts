export const HISTORY_PAGE_SIZE = 10

function toNonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

export function getVisibleHistoryCount(requestedCount: number, totalRuns: number): number {
  return Math.min(toNonNegativeInteger(requestedCount), toNonNegativeInteger(totalRuns))
}

export function getNextHistoryCount(currentCount: number, totalRuns: number): number {
  const total = toNonNegativeInteger(totalRuns)
  return Math.min(total, getVisibleHistoryCount(currentCount, total) + HISTORY_PAGE_SIZE)
}
