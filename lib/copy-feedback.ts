export type CopyFeedbackStatus = "copied" | "error" | null

export type CopyFeedbackOptions = {
  writeText: (text: string) => Promise<void>
  schedule: (callback: () => void) => unknown
  cancel: (handle: unknown) => void
  onStatus: (status: CopyFeedbackStatus) => void
}

export type CopyFeedbackController = {
  copy: (text: string) => Promise<boolean>
  dispose: () => void
}

export function createCopyFeedbackController(options: CopyFeedbackOptions): CopyFeedbackController {
  let timer: unknown = null
  let disposed = false
  let operation = 0

  function clearTimer(): void {
    if (timer === null) return
    options.cancel(timer)
    timer = null
  }

  async function copy(text: string): Promise<boolean> {
    if (disposed || typeof text !== "string" || text.length === 0) return false
    const currentOperation = ++operation
    clearTimer()
    try {
      await options.writeText(text)
      if (disposed || currentOperation !== operation) return false
      options.onStatus("copied")
      timer = options.schedule(() => {
        if (disposed || currentOperation !== operation) return
        timer = null
        options.onStatus(null)
      })
      return true
    } catch {
      if (disposed || currentOperation !== operation) return false
      options.onStatus("error")
      return false
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    operation += 1
    clearTimer()
    options.onStatus(null)
  }

  return { copy, dispose }
}
