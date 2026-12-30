import type { ComparisonInput, ComparisonOutcome } from "./compare-run"

export type PromptSuiteCase = { id: string; prompt: string }
export type PromptSuite = { schemaVersion: 1; cases: PromptSuiteCase[] }
export type PromptSuiteProgressStatus = "queued" | "running" | "completed" | "cancelled" | "failed" | "not-run"
export type PromptSuiteProgress = PromptSuiteCase & { status: PromptSuiteProgressStatus }

export const MAX_PROMPT_SUITE_CASES = 50
export const MAX_PROMPT_SUITE_PROMPT_LENGTH = 4000
export const MAX_PROMPT_SUITE_BYTES = 128 * 1024
const CASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/

export function createPromptSuiteTemplate(): string {
  return JSON.stringify({
    schemaVersion: 1,
    cases: [
      { id: "concise-summary", prompt: "Summarise the main trade-offs in a concise paragraph." },
      { id: "edge-cases", prompt: "List important edge cases and explain how you would test them." },
    ],
  }, null, 2)
}

export function parsePromptSuite(rawJson: string): { ok: true; suite: PromptSuite } | { ok: false; error: string } {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return { ok: false, error: "Enter a prompt suite JSON document." }
  }
  if (new TextEncoder().encode(rawJson).byteLength > MAX_PROMPT_SUITE_BYTES) {
    return { ok: false, error: "Prompt suite exceeds the 128 KB size limit." }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { ok: false, error: "Prompt suite must be valid JSON." }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "Prompt suite must be a JSON object." }
  }

  const record = parsed as Record<string, unknown>
  if (record.schemaVersion !== 1) {
    return { ok: false, error: "Prompt suite schemaVersion must be 1." }
  }
  if (!Array.isArray(record.cases) || record.cases.length === 0 || record.cases.length > MAX_PROMPT_SUITE_CASES) {
    return { ok: false, error: "Prompt suite must contain between 1 and 50 cases." }
  }

  const ids = new Set<string>()
  const cases: PromptSuiteCase[] = []
  for (let index = 0; index < record.cases.length; index += 1) {
    const candidate: unknown = record.cases[index]
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
      return { ok: false, error: "Prompt suite case " + (index + 1) + " must be an object." }
    }
    const item = candidate as Record<string, unknown>
    if (typeof item.id !== "string" || !CASE_ID_PATTERN.test(item.id)) {
      return { ok: false, error: "Prompt suite case " + (index + 1) + " has an invalid id." }
    }
    if (ids.has(item.id)) return { ok: false, error: "Prompt suite case ids must be unique." }
    if (typeof item.prompt !== "string" || item.prompt.trim().length === 0) {
      return { ok: false, error: "Prompt suite case " + item.id + " must include prompt text." }
    }
    if (item.prompt.length > MAX_PROMPT_SUITE_PROMPT_LENGTH) {
      return { ok: false, error: "Prompt suite case " + item.id + " exceeds the 4,000-character prompt limit." }
    }
    ids.add(item.id)
    cases.push({ id: item.id, prompt: item.prompt })
  }
  return { ok: true, suite: { schemaVersion: 1, cases } }
}

export async function executePromptSuite(
  cases: readonly PromptSuiteCase[],
  runner: { start: (input: ComparisonInput) => Promise<ComparisonOutcome> },
  input: Omit<ComparisonInput, "prompt">,
  options: {
    onProgress?: (progress: PromptSuiteProgress[]) => void
    shouldStop?: () => boolean
  } = {}
): Promise<PromptSuiteProgress[]> {
  const progress: PromptSuiteProgress[] = cases.map(item => ({ ...item, status: "queued" }))
  const publish = () => options.onProgress?.(progress.map(item => ({ ...item })))
  publish()

  const markRemainingNotRun = (startAt: number) => {
    for (let index = startAt; index < progress.length; index += 1) {
      const item = progress[index]
      if (item?.status === "queued") progress[index] = { ...item, status: "not-run" }
    }
  }

  for (let index = 0; index < progress.length; index += 1) {
    if (options.shouldStop?.()) {
      markRemainingNotRun(index)
      publish()
      break
    }

    const item = progress[index]
    if (!item) continue
    progress[index] = { ...item, status: "running" }
    publish()

    let outcome: ComparisonOutcome
    try {
      outcome = await runner.start({ ...input, prompt: item.prompt })
    } catch {
      outcome = { status: "failed", run: null, responses: {} }
    }

    if (outcome.status === "completed") {
      progress[index] = { ...progress[index]!, status: "completed" }
      publish()
      continue
    }
    if (outcome.status === "cancelled") {
      progress[index] = { ...progress[index]!, status: "cancelled" }
      markRemainingNotRun(index + 1)
      publish()
      break
    }

    progress[index] = { ...progress[index]!, status: "failed" }
    publish()
  }

  return progress.map(item => ({ ...item }))
}
