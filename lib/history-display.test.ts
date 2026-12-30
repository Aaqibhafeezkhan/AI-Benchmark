import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { getNextHistoryCount, getVisibleHistoryCount, HISTORY_PAGE_SIZE } from "./history-display"

describe("saved run history visibility", () => {
  it("shows no runs for empty history", () => {
    assert.equal(getVisibleHistoryCount(HISTORY_PAGE_SIZE, 0), 0)
    assert.equal(getNextHistoryCount(0, 0), 0)
  })

  it("shows all runs when history contains at most ten entries", () => {
    assert.equal(getVisibleHistoryCount(HISTORY_PAGE_SIZE, 10), 10)
    assert.equal(getVisibleHistoryCount(HISTORY_PAGE_SIZE, 5), 5)
  })

  it("reveals the final retained run when history contains eleven entries", () => {
    assert.equal(getVisibleHistoryCount(HISTORY_PAGE_SIZE, 11), 10)
    assert.equal(getNextHistoryCount(10, 11), 11)
    assert.equal(getNextHistoryCount(11, 11), 11)
  })

  it("reveals all thirty retained runs in newest-first pages of ten", () => {
    const newestFirst = Array.from({ length: 30 }, (_, index) => index)
    const firstPage = newestFirst.slice(0, getVisibleHistoryCount(10, newestFirst.length))
    assert.deepEqual(firstPage, Array.from({ length: 10 }, (_, index) => index))
    const secondCount = getNextHistoryCount(10, newestFirst.length)
    assert.equal(secondCount, 20)
    const secondPage = newestFirst.slice(0, getVisibleHistoryCount(secondCount, newestFirst.length))
    assert.deepEqual(secondPage, Array.from({ length: 20 }, (_, index) => index))
    const finalCount = getNextHistoryCount(secondCount, newestFirst.length)
    assert.equal(finalCount, 30)
    assert.equal(getVisibleHistoryCount(finalCount, newestFirst.length), 30)
  })

  it("clamps stale and invalid counts to the retained history length", () => {
    assert.equal(getVisibleHistoryCount(30, 11), 11)
    assert.equal(getVisibleHistoryCount(-5, 11), 0)
    assert.equal(getVisibleHistoryCount(4.9, 11), 4)
    assert.equal(getNextHistoryCount(Number.NaN, 11), 10)
    assert.equal(getNextHistoryCount(10, -1), 0)
  })
})
