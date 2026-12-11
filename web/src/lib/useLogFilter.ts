import { startTransition, useEffect, useMemo, useState } from 'react'
import { normalizeLogFormat, parseLogLines, type LogLevel, type LogLine } from './logTone'

const EMPTY_MATCHES: LogLine[] = []
const SYNC_SEARCH_LIMIT = 4_000

export function useLogFilter(log: string, format: unknown, query: string, onlyMatches: boolean, history: readonly LogLine[]) {
  const [hiddenLevels, setHiddenLevels] = useState<ReadonlySet<LogLevel>>(() => new Set())
  const logFormat = normalizeLogFormat(format)
  const tail = useMemo(() => parseLogLines(log, logFormat), [log, logFormat])
  const lines = useMemo(() => history.length ? history.concat(tail) : tail, [history, tail])
  const enabledLines = useMemo(() => hiddenLevels.size
    ? lines.filter(entry => entry.level === undefined || !hiddenLevels.has(entry.level))
    : lines, [hiddenLevels, lines])
  const largeSearch = Boolean(query && enabledLines.length > SYNC_SEARCH_LIMIT)
  const [searchResult, setSearchResult] = useState<{ source: readonly LogLine[], query: string, matches: LogLine[] }>()
  const smallMatches = useMemo(() => query && !largeSearch
    ? enabledLines.filter(({ line }) => line.toLowerCase().includes(query))
    : EMPTY_MATCHES, [enabledLines, largeSearch, query])
  const currentResult = searchResult?.source === enabledLines && searchResult.query === query ? searchResult.matches : undefined
  const searching = largeSearch && !currentResult
  const matchingLines = largeSearch ? currentResult ?? EMPTY_MATCHES : smallMatches

  useEffect(() => {
    if (!largeSearch) {
      setSearchResult(undefined)
      return
    }
    let offset = 0
    const matches: LogLine[] = []
    let timer: number

    const scan = () => {
      const deadline = performance.now() + 5
      do {
        const end = Math.min(offset + 128, enabledLines.length)
        for (; offset < end; offset++) {
          const entry = enabledLines[offset]
          if (entry.line.toLowerCase().includes(query)) matches.push(entry)
        }
      } while (offset < enabledLines.length && performance.now() < deadline)

      if (offset < enabledLines.length) timer = window.setTimeout(scan)
      else startTransition(() => setSearchResult({ source: enabledLines, query, matches }))
    }

    timer = window.setTimeout(scan)
    return () => window.clearTimeout(timer)
  }, [enabledLines, largeSearch, query])

  function toggleLevel(level: LogLevel) {
    setHiddenLevels(current => {
      const next = new Set(current)
      if (!next.delete(level)) next.add(level)
      return next
    })
  }

  return {
    lines,
    visibleLines: query && onlyMatches && !searching ? matchingLines : enabledLines,
    matches: matchingLines,
    searching,
    hiddenLevels,
    toggleLevel,
  }
}
