import type { RunEnvironment } from "./types"

const LOGICAL_CORE_BUCKETS: readonly RunEnvironment["logicalCoresBucket"][] = [
  "unknown", "1-2", "3-4", "5-8", "9+",
]

export function createRunEnvironment(
  webgpuAdapterAvailable: boolean | null,
  logicalCores?: number
): RunEnvironment {
  const cores = typeof logicalCores === "number" && Number.isFinite(logicalCores) && logicalCores > 0
    ? Math.floor(logicalCores)
    : null
  const logicalCoresBucket: RunEnvironment["logicalCoresBucket"] =
    cores === null ? "unknown" :
    cores <= 2 ? "1-2" :
    cores <= 4 ? "3-4" :
    cores <= 8 ? "5-8" : "9+"

  return {
    webgpuAdapterAvailable: webgpuAdapterAvailable === true,
    logicalCoresBucket,
  }
}

export function validateRunEnvironment(value: unknown): RunEnvironment | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 2 || !keys.includes("webgpuAdapterAvailable") || !keys.includes("logicalCoresBucket")) return null
  if (typeof record.webgpuAdapterAvailable !== "boolean") return null
  if (typeof record.logicalCoresBucket !== "string" ||
      !LOGICAL_CORE_BUCKETS.includes(record.logicalCoresBucket as RunEnvironment["logicalCoresBucket"])) return null

  return {
    webgpuAdapterAvailable: record.webgpuAdapterAvailable,
    logicalCoresBucket: record.logicalCoresBucket as RunEnvironment["logicalCoresBucket"],
  }
}
