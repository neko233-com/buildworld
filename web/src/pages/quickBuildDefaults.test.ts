// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { canBuildWithBooleanDefaults } from './projectBuildFlow'

describe('default build parameters', () => {
  it('uses the disabled log-attach default for a normal build', () => {
    expect(canBuildWithBooleanDefaults([{ name: 'ATTACH_LIVE_LOG_ONLY', type: 'boolean', default: false }])).toBe(true)
  })

  it('keeps other parameter forms available', () => {
    expect(canBuildWithBooleanDefaults([{ name: 'RUN', type: 'boolean', default: true }])).toBe(false)
    expect(canBuildWithBooleanDefaults([{ name: 'TOKEN', type: 'password', required: true }])).toBe(false)
    expect(canBuildWithBooleanDefaults([{ name: 'RUN', type: 'boolean', default: false, required: true }])).toBe(false)
    expect(canBuildWithBooleanDefaults([])).toBe(false)
  })
})
