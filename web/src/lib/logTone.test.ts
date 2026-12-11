import { describe, expect, it, vi } from 'vitest'
import { LOG_TONE_STORAGE_KEY, logTone, normalizeLogFormat, parseLogLines, readLogTonePreference, writeLogTonePreference } from './logTone'

describe('logTone', () => {
  it('detects common error and warning levels and defaults every other line to info', () => {
    expect(logTone('\u001b[31mlevel=ERROR request failed\u001b[0m')).toBe('error')
    expect(logTone('process exited with exit status 2')).toBe('error')
    expect(logTone('[WARN] retry timed out')).toBe('warning')
    expect(logTone('⚠️ using fallback')).toBe('warning')
    expect(logTone('[INFO] server ready')).toBe('info')
    expect(logTone('plain application output')).toBe('info')
    expect(logTone('')).toBe('info')
  })

  it('defaults the shared preference on and persists explicit changes', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => { values.set(key, value) }),
    }

    expect(readLogTonePreference(storage)).toBe(true)
    writeLogTonePreference(false, storage)
    expect(storage.setItem).toHaveBeenCalledWith(LOG_TONE_STORAGE_KEY, 'false')
    expect(readLogTonePreference(storage)).toBe(false)
  })

  it('keeps a complete numbered stack trace in the originating error tone', () => {
    const lines = [
      '[15:46:49] [Live Log Monitor] ERROR room loading timed out',
      '[15:46:49] [Live Log Monitor] === Stack Trace ===',
      '[15:46:49] [Live Log Monitor]   [0] logger.Error at logger233.go:985',
      '[15:46:49] [Live Log Monitor]   [1] betfish_module.load.func1 at bet_fish_service.go:1076',
      '[15:46:49] [Live Log Monitor] ====================',
      '[15:46:50] [Live Log Monitor] service recovered',
    ]

    const entries = parseLogLines(lines.join('\n'), 'text')
    expect(entries.map(entry => entry.tone)).toEqual(['error', 'error', 'error', 'error', 'error', 'info'])
    expect(entries.map(entry => entry.level)).toEqual(['error', 'error', 'error', 'error', 'error', undefined])
  })

  it('reads application levels from the declared format and keeps unclassified output', () => {
    const lines = [
      '[15:46:49] [Watch] 2026-12-11 15:46:49,033 | WARN | socket reset',
      '[15:46:49] [INFO] [Watch] waiting after an error',
      '[15:46:49] [Watch] {"level":20,"msg":"a warning is mentioned"}',
      '[15:46:49] [Watch] {"severity":"error","message":"connection lost"}',
      '[15:46:49] [Watch] {"message":"has no level but mentions error"}',
      '[15:46:49] [Watch] {incomplete JSON',
    ].join('\n')

    expect(parseLogLines(lines, normalizeLogFormat(undefined)).map(entry => entry.level))
      .toEqual(['warn', 'info', undefined, undefined, undefined, undefined])
    const json = parseLogLines(lines, 'json')
    expect(json.map(entry => entry.level)).toEqual(['warn', 'info', 'debug', 'error', undefined, undefined])
    expect(json[2].line).toBe('{"level":20,"msg":"a warning is mentioned"}')
    expect(json[4].tone).toBe('info')
  })

  it('maps trace and fatal output to the four supported levels', () => {
    const text = ['[TRACE] detail', 'FATAL: stopped', 'level=critical msg=failed'].join('\n')
    const json = ['{"level":10}', '{"level":60}', '{"severity":"panic"}'].join('\n')

    expect(parseLogLines(text, 'text').map(entry => entry.level)).toEqual(['debug', 'error', 'error'])
    expect(parseLogLines(json, 'json').map(entry => entry.level)).toEqual(['debug', 'error', 'error'])
  })
})
