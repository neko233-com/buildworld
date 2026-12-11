import { buildLogMessage } from './buildTimeline'

export type LogFormat = 'text' | 'json'
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unclassified'] as const
export type LogLevel = typeof LOG_LEVELS[number]
type LogTone = 'error' | 'warning' | 'info'

export type LogLine = {
  line: string
  index: number
  level: LogLevel
  tone: LogTone
}

export const LOG_TONE_STORAGE_KEY = 'buildworld.logs.colorize'

const levelAliases: ReadonlyMap<string, LogLevel> = new Map([
  ['trace', 'trace'],
  ['debug', 'debug'],
  ['info', 'info'], ['information', 'info'],
  ['warn', 'warn'], ['warning', 'warn'],
  ['error', 'error'], ['err', 'error'], ['erro', 'error'],
  ['fatal', 'fatal'], ['critical', 'fatal'], ['panic', 'fatal'],
])
const numericLevels: ReadonlyMap<number, LogLevel> = new Map([
  [10, 'trace'], [20, 'debug'], [30, 'info'], [40, 'warn'], [50, 'error'], [60, 'fatal'],
])

export function normalizeLogFormat(value: unknown): LogFormat {
  return value === 'json' ? 'json' : 'text'
}

function normalizeLogLevel(value: unknown): LogLevel | undefined {
  if (typeof value === 'string') return levelAliases.get(value.trim().toLowerCase())
  if (typeof value === 'number') return numericLevels.get(value)
}

function jsonLogLevel(message: string): LogLevel | undefined {
  if (!message.startsWith('{')) return
  try {
    const { level, severity } = JSON.parse(message)
    return normalizeLogLevel(level) ?? normalizeLogLevel(severity) ?? 'unclassified'
  } catch {
    return
  }
}

function textLogLevel(message: string): LogLevel | undefined {
  const body = message.replace(/^(?:\[?(?:\d{4}[-/]\d{2}[-/]\d{2}[T ])?\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?\s*\|?\s*)/, '')
  const prefix = /^(?:\[([a-z]+)\]|([a-z]+)(?=\s|[:|]|$))/i.exec(body)
  const level = normalizeLogLevel(prefix?.[1] ?? prefix?.[2])
  if (level) return level
  const fields = /([\w.]+)=(?:"((?:\\.|[^"\\])*)"|([^\s"]+))(?:\s+|$)/gy
  for (let field = fields.exec(body); field; field = fields.exec(body)) {
    if (/^(level|severity)$/i.test(field[1])) return normalizeLogLevel(field[2] ?? field[3])
  }
}

export function logTone(line: string): LogTone {
  if (/\b(?:error|erro|fatal|panic|failed|failure|exception|critical)\b|\bexit status\s+[1-9]\d*\b|\bnon[- ]zero\b|❌/i.test(line)) return 'error'
  if (/\bwarn(?:ing)?\b|\bcancel(?:led|ed)?\b|\btimed?\s*out\b|\btimeout\b|⚠(?:️)?/i.test(line)) return 'warning'
  return 'info'
}

function logMessage(line: string): string {
  return line.replace(/^(?:\[[^\]]+\]\s*){0,2}/, '')
}

function isStackTraceHeader(line: string): boolean {
  return /^\s*(?:=+\s*)?stack trace(?:\s*=+)?\s*$/i.test(logMessage(line))
}

function isStackFrame(line: string): boolean {
  return /^\s*(?:\[\d+\]\s+|at\s+|caused by:|suppressed:|\.{3}\s+\d+\s+more|=+\s*$)/i.test(logMessage(line))
}

export function parseLogLines(log: string, format: LogFormat): LogLine[] {
  if (!log) return []
  let errorStack = false
  let previousLevel: LogLevel = 'unclassified'
  let previousTone: LogTone = 'info'

  return log.split(/\r?\n/).map((raw, index) => {
    const line = buildLogMessage(raw)
    // SGR sequences can surround a level name in terminal output.
    // eslint-disable-next-line no-control-regex
    const message = line.replace(/\x1b\[[0-9;]*m/g, '').trimStart()
    const jsonLevel = format === 'json' ? jsonLogLevel(message) : undefined
    let level = jsonLevel ?? textLogLevel(message) ?? 'unclassified'
    let tone = level === 'error' || level === 'fatal' ? 'error'
      : level === 'warn' ? 'warning'
      : level === 'unclassified' && !jsonLevel ? logTone(line) : 'info'

    if ((previousTone === 'error' && isStackTraceHeader(raw)) || (errorStack && isStackFrame(raw))) {
      errorStack = true
      level = previousLevel
      tone = 'error'
    } else {
      errorStack = false
    }

    previousLevel = level
    previousTone = tone
    return { line, index, level, tone }
  })
}

function browserStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage
  } catch {
    return undefined
  }
}

export function readLogTonePreference(storage = browserStorage()): boolean {
  try {
    return storage?.getItem(LOG_TONE_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

export function writeLogTonePreference(enabled: boolean, storage = browserStorage()): void {
  try {
    storage?.setItem(LOG_TONE_STORAGE_KEY, String(enabled))
  } catch {
    // Rendering logs must keep working when storage is unavailable.
  }
}
