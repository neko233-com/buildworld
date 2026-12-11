import { useMemo, useState } from 'react'
import { normalizeLogFormat, parseLogLines, type LogLevel } from './logTone'

export function useLogFilter(log: string, format: unknown, query: string, onlyMatches: boolean) {
  const [hiddenLevels, setHiddenLevels] = useState<ReadonlySet<LogLevel>>(() => new Set())
  const logFormat = normalizeLogFormat(format)
  const lines = useMemo(() => parseLogLines(log, logFormat), [log, logFormat])
  const enabledLines = useMemo(() => hiddenLevels.size
    ? lines.filter(entry => entry.level === undefined || !hiddenLevels.has(entry.level))
    : lines, [hiddenLevels, lines])
  const matchingLines = useMemo(() => query
    ? enabledLines.filter(({ line }) => line.toLowerCase().includes(query))
    : [], [enabledLines, query])

  function toggleLevel(level: LogLevel) {
    setHiddenLevels(current => {
      const next = new Set(current)
      if (!next.delete(level)) next.add(level)
      return next
    })
  }

  return {
    lines,
    visibleLines: query && onlyMatches ? matchingLines : enabledLines,
    matches: matchingLines,
    hiddenLevels,
    toggleLevel,
  }
}
