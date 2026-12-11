export type TimelineStepStatus = 'pending' | 'running' | 'success' | 'failed' | 'skipped' | 'cancelled'

export interface BuildTimelineStep {
  index: number
  stage: string
  name: string
  status: TimelineStepStatus
}

export interface BuildTimeline {
  build_status: string
  current_step: number
  total_steps: number
  completed_steps: number
  steps: BuildTimelineStep[]
}

export function visibleBuildLog(log = '', trimTail = true): string {
  const visible = log
    .split('\n')
    .filter(line => !line.includes('::buildworld:plan ') && !line.includes('::buildworld:release-result '))
    .join('\n')
  return trimTail ? visible.trimEnd() : visible
}

// Remove only the BuildWorld envelope; application timestamps, levels and
// indentation belong to the original output and must remain visible.
export function buildLogMessage(line: string): string {
  return line.replace(/^\[\d{2}:\d{2}:\d{2}\] \[(?:(INFO|WARN|ERROR|DEBUG)\] \[)?[^\]\r\n]*\] ?/, (_prefix, level: string | undefined) => level ? `[${level}] ` : '')
}

export function timelineProgress(timeline?: BuildTimeline | null): number {
  if (!timeline?.total_steps) return 0
  if (timeline.build_status === 'success') return 100
  return Math.round((timeline.completed_steps / timeline.total_steps) * 100)
}
