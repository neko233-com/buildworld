import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { api, type BuildLogResponse } from '../api'
import { visibleBuildLog } from './buildTimeline'
import { BUILD_LOG_WINDOW_MAX_LINES } from './logFollow'
import { normalizeLogFormat, parseLogLines, type LogLine } from './logTone'

const EMPTY_LOG_LINES: LogLine[] = []
export const MAX_LOG_HISTORY_LINES = 100_000
export const LOG_HISTORY_PREFETCH_DISTANCE = 96

export function useLogHistory(buildID: number, snapshot: BuildLogResponse | null, format: unknown) {
  const [history, setHistory] = useState<{
    head: string
    before: number
    hasOlder: boolean
    limit: number
    olderCount: number
    pages: LogLine[][]
  } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [cleared, setCleared] = useState(false)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => pending.current?.abort(), [])
  const reset = useCallback(() => {
    pending.current?.abort()
    pending.current = null
    setLoading(false)
    setError('')
    setHistory(null)
  }, [])

  const limit = history?.limit ?? snapshot?.history_lines ?? MAX_LOG_HISTORY_LINES
  const before = history?.before ?? snapshot?.before
  const hasOlder = history?.hasOlder ?? snapshot?.has_older
  const olderCount = history?.olderCount ?? 0
  const snapshotHead = useMemo(() => visibleBuildLog(snapshot?.log), [snapshot?.log])
  const head = history?.head ?? snapshotHead
  const headCount = useMemo(() => head ? head.split('\n').length : 0, [head])
  const remaining = Math.max(0, limit - headCount - olderCount)
  const canLoad = !cleared && Boolean(before && hasOlder && remaining)
  const historyLines = useMemo(() => history?.pages.flat() ?? EMPTY_LOG_LINES, [history])

  const loadOlder = async () => {
    if (!canLoad || !before || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError('')
    try {
      const page = await api.getBuildLogs(buildID, {
        history: true,
        before,
        tailLines: Math.min(remaining, BUILD_LOG_WINDOW_MAX_LINES),
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      // Omit the page terminator while leaving actual empty rows in the body.
      const text = visibleBuildLog(page.log.replace(/\r?\n$/, ''), false)
      const parsed = parseLogLines(text, normalizeLogFormat(format))
      const added = parsed.slice(-remaining)
      const firstIndex = -olderCount - added.length
      for (let offset = 0; offset < added.length; offset++) added[offset].index = firstIndex + offset
      setHistory({
        head,
        before: page.before ?? 0,
        hasOlder: Boolean(page.has_older && page.before && page.before < before),
        limit,
        olderCount: olderCount + added.length,
        pages: added.length ? [added, ...(history?.pages ?? [])] : history?.pages ?? [],
      })
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setLoading(false)
      }
    }
  }

  return {
    head: history?.head,
    historyLines,
    olderCount,
    limit,
    canLoad,
    atLimit: !cleared && Boolean(hasOlder && !remaining),
    loading,
    error,
    loadOlder,
    reset,
    clear: () => { reset(); setCleared(true) },
  }
}

// On a prepend, keep the same existing row at the same visual position. The
// virtualiser can then recompute its range without resetting to the new top.
export function useLogPrependAnchor(
  ref: RefObject<HTMLElement | null>,
  visible: readonly LogLine[],
  olderCount: number,
  rowHeight: number,
  measure: () => void,
) {
  const previous = useRef(olderCount)
  useLayoutEffect(() => {
    const oldCount = previous.current
    previous.current = olderCount
    if (olderCount <= oldCount || !ref.current) return
    const firstOld = visible.findIndex(line => line.index >= -oldCount)
    if (firstOld > 0) {
      ref.current.scrollTop += firstOld * rowHeight
      measure()
    }
  }, [olderCount, visible, ref, rowHeight, measure])
}
