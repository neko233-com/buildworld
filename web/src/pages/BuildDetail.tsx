import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Activity, AlertTriangle, Ban, Check, Circle, Copy, Download, Eraser, ExternalLink, FileText, Filter, FlaskConical, GitBranch, GitCommitHorizontal, LoaderCircle, Package, Palette, PanelRightClose, PanelRightOpen, Pause, Pin, PinOff, Play, RotateCcw, Search, Settings2, SlidersHorizontal, Square, Upload, UserRound, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { api, type BuildLogResponse } from '../api'
import { useApi, useVisiblePolling } from '../hooks'
import { useBuildLogStream } from '../useBuildLogStream'
import { dialogs } from '../components/AppDialogs'
import { PageState } from '../components/PageState'
import { timelineProgress, visibleBuildLog, type BuildTimelineStep } from '../lib/buildTimeline'
import { BUILD_LOG_WINDOW_MAX_CHARACTERS, BUILD_LOG_WINDOW_MAX_LINES, isNearLogBottom } from '../lib/logFollow'
import { LOG_VIRTUALIZATION_THRESHOLD, useVirtualLogWindow } from '../lib/logVirtualization'
import { readLogTonePreference, writeLogTonePreference } from '../lib/logTone'
import { useLogFilter } from '../lib/useLogFilter'
import { LOG_HISTORY_PREFETCH_DISTANCE, useLogHistory, useLogPrependAnchor } from '../lib/useLogHistory'
import { BuildLogHistory } from '../components/BuildLogHistory'
import { LogLevelFilters } from '../components/LogLevelFilters'
import { buildTriggerLabel } from '../lib/buildPresentation'
import { canEdit } from '../authz'
import { formatDateTime } from '../lib/dateTime'
import { formatDuration } from '../lib/durationPresentation'
import BuildApprovalPanel from '../components/BuildApprovalPanel'
import BuildProblemsPanel from '../components/BuildProblemsPanel'
import PluginActionLinks from '../components/PluginActionLinks'
import { BuildStatusBadge } from '../components/BuildStatusBadge'
import { JenkinsHeaderBreadcrumb } from '../components/JenkinsPageShell'
import ReplayBuildDialog from '../components/ReplayBuildDialog'
import './BuildDetail.jenkins.css'

function formatSize(bytes?: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function parseParameters(value?: string): Array<[string, unknown]> {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.entries(parsed) : []
  } catch {
    return []
  }
}

function parameterValue(name: string, value: unknown): string {
  if (/(password|passwd|secret|token|key)/i.test(name)) return '••••••••'
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

function highlightLogLine(line: string, query: string): ReactNode {
  if (!query) return line
  const lowerLine = line.toLocaleLowerCase()
  const lowerQuery = query.toLocaleLowerCase()
  const fragments: ReactNode[] = []
  let cursor = 0
  let match = lowerLine.indexOf(lowerQuery)
  while (match >= 0) {
    if (match > cursor) fragments.push(line.slice(cursor, match))
    fragments.push(<mark key={`${match}-${cursor}`}>{line.slice(match, match + query.length)}</mark>)
    cursor = match + query.length
    match = lowerLine.indexOf(lowerQuery, cursor)
  }
  if (cursor < line.length) fragments.push(line.slice(cursor))
  return fragments
}

function TimelineStatusIcon({ status }: { status: BuildTimelineStep['status'] }) {
  if (status === 'success') return <Check size={14} />
  if (status === 'failed') return <X size={14} />
  if (status === 'running') return <LoaderCircle size={14} className="timeline-spinner" />
  if (status === 'skipped' || status === 'cancelled') return <Ban size={13} />
  return <Circle size={12} />
}

interface StageRailItem {
  name: string
  status: BuildTimelineStep['status']
}

const stageStatusPriority: Record<BuildTimelineStep['status'], number> = {
  skipped: 0,
  success: 1,
  pending: 2,
  cancelled: 3,
  running: 4,
  failed: 5,
}

// The build timeline records individual steps. The compact rail is stage-only,
// so preserve first-seen order while exposing the most actionable stage state.
function stageRailItems(steps: BuildTimelineStep[]): StageRailItem[] {
  const items = new Map<string, StageRailItem>()
  for (const step of steps) {
    const name = (step.stage || step.name).trim()
    if (!name) continue
    const existing = items.get(name)
    if (!existing) {
      items.set(name, { name, status: step.status })
      continue
    }
    if (stageStatusPriority[step.status] > stageStatusPriority[existing.status]) {
      existing.status = step.status
    }
  }
  return [...items.values()]
}

type BuildDetailTab = 'current' | 'problems' | 'artifacts'

export default function BuildDetail() {
  const { id } = useParams<{ id: string }>()
  return <BuildDetailPage key={id} />
}

function BuildDetailPage() {
  const { locale, t } = useI18n()
  const editable = canEdit()
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const buildId = Number(id)
  const validBuildId = Number.isSafeInteger(buildId) && buildId > 0
  const requestedTab = searchParams.get('tab')
  const activeTab: BuildDetailTab = requestedTab === 'problems' || requestedTab === 'artifacts' ? requestedTab : 'current'
  const { data: build, loading, error, reload: reloadBuild, poll: pollBuild } = useApi(() => validBuildId ? api.getBuild(buildId, { includeLog: false }) : Promise.resolve(null), [buildId, validBuildId])
  const projectId = Number(build?.project_id)
  const { data: buildProject } = useApi(() => Number.isSafeInteger(projectId) && projectId > 0 ? api.getProject(projectId) : Promise.resolve(null), [projectId])
  const { data: logsResp, loading: logsLoading, error: logsError, reload: reloadLogs, poll: pollLogs } = useApi<BuildLogResponse>(() => validBuildId
    ? api.getBuildLogs(buildId, { history: true, tailLines: BUILD_LOG_WINDOW_MAX_LINES, tailCharacters: BUILD_LOG_WINDOW_MAX_CHARACTERS })
    : Promise.resolve({ log: '' }), [buildId, validBuildId])
  const { data: timeline, error: timelineError, reload: reloadTimeline, poll: pollTimeline } = useApi(() => validBuildId ? api.getBuildTimeline(buildId) : Promise.resolve(null), [buildId, validBuildId])
  const loadProblems = activeTab === 'problems' || ['failed', 'test_failed', 'unstable'].includes(build?.status)
  const { data: problems, loading: problemsLoading, error: problemsError, reload: reloadProblems, poll: pollProblems } = useApi(() => validBuildId && loadProblems ? api.getBuildProblems(buildId) : Promise.resolve(null), [loadProblems, buildId, validBuildId])
  const { data: artifacts, loading: artifactsLoading, error: artifactsError, reload: reloadArtifacts, poll: pollArtifacts } = useApi(() => validBuildId ? api.listArtifacts(buildId) : Promise.resolve([]), [buildId, validBuildId])
  const [retrying, setRetrying] = useState(false)
  const [replayOpen, setReplayOpen] = useState(false)
  const [pinning, setPinning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [downloading, setDownloading] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const consoleRef = useRef<HTMLPreElement>(null)
  const followConsoleRef = useRef(true)
  const activeBuildRef = useRef<number | null>(null)
  const [followConsole, setFollowConsole] = useState(true)
  const [colorizeLogs, setColorizeLogs] = useState(readLogTonePreference)
  const [logQuery, setLogQuery] = useState('')
  const [activeLogMatch, setActiveLogMatch] = useState(0)
  const [filterLogMatches, setFilterLogMatches] = useState(false)
  const [narrowDesktop, setNarrowDesktop] = useState(() => window.matchMedia?.('(max-width: 1399px)').matches ?? false)
  const [stageRailPreference, setStageRailPreference] = useState<boolean | null>(null)
  const stageRailExpanded = stageRailPreference ?? !narrowDesktop
  const requestedStageLogRef = useRef<string | null>(null)
  const stageRail = useMemo(() => stageRailItems(timeline?.steps || []), [timeline?.steps])

  const isExecuting = build?.status === 'running'
  const isActive = isExecuting || build?.status === 'pending' || build?.status === 'queued' || build?.status === 'pending_approval'
  const isFinished = !!build?.status && !isActive
  const history = useLogHistory(buildId, logsResp, build?.log_format)
  const { log: liveLog, state: liveLogState, clearLog } = useBuildLogStream({
    buildID: buildId,
    enabled: validBuildId && isActive,
    snapshot: logsResp?.log,
    lineLimit: Math.min(BUILD_LOG_WINDOW_MAX_LINES, history.limit),
    reloadSnapshot: reloadLogs,
    onBuildStatus: reloadBuild,
  })
  const displayedLog = useMemo(() => history.head ?? visibleBuildLog(liveLog), [history.head, liveLog])
  const rawConsoleLines = useMemo(() => displayedLog ? displayedLog.split(/\r?\n/) : [], [displayedLog])
  const normalizedLogQuery = useDeferredValue(logQuery.trim().toLowerCase())
  const { lines: consoleLines, matches: logMatches, visibleLines: visibleConsoleLines, hiddenLevels, searching, toggleLevel } =
    useLogFilter(displayedLog, build?.log_format, normalizedLogQuery, filterLogMatches, history.historyLines)
  const outputLineCount = useMemo(() => consoleLines.filter(({ line }) => line).length, [consoleLines])
  const currentLogMatch = logMatches[Math.min(activeLogMatch, logMatches.length - 1)]
  const virtualizeConsoleLog = visibleConsoleLines.length > LOG_VIRTUALIZATION_THRESHOLD
  const virtualConsoleLog = useVirtualLogWindow(consoleRef, visibleConsoleLines.length, 14 * 1.66, virtualizeConsoleLog)
  const renderedConsoleLines = useMemo(() => visibleConsoleLines.slice(virtualConsoleLog.start, virtualConsoleLog.end), [virtualConsoleLog.end, virtualConsoleLog.start, visibleConsoleLines])
  useLogPrependAnchor(consoleRef, visibleConsoleLines, history.olderCount, 14 * 1.66, virtualConsoleLog.measureNow)
  const liveLogStatus = t(`builds.${liveLogState}`)
  const problemsPending = problemsLoading || (!!build && !problems && !problemsError)

  const refreshActiveBuild = useCallback(() => {
    void pollBuild()
    if (activeTab === 'current') {
      void pollTimeline()
      if (liveLogState !== 'live') void pollLogs()
    }
    if (activeTab === 'problems') void pollProblems()
    if (activeTab === 'artifacts') void pollArtifacts()
  }, [activeTab, liveLogState, pollArtifacts, pollBuild, pollLogs, pollProblems, pollTimeline])
  useVisiblePolling(refreshActiveBuild, isActive ? 2_000 : null)

  useEffect(() => {
    const wasActive = activeBuildRef.current === buildId
    if (isActive) activeBuildRef.current = buildId
    if (!wasActive || !isFinished) return
    activeBuildRef.current = null
    reloadLogs()
    reloadTimeline()
    reloadArtifacts()
    if (activeTab === 'problems') reloadProblems()
  }, [activeTab, buildId, isActive, isFinished, reloadArtifacts, reloadLogs, reloadProblems, reloadTimeline])

  useEffect(() => {
    followConsoleRef.current = true
    setFollowConsole(true)
  }, [buildId])

  useLayoutEffect(() => {
    if (activeTab !== 'current') return
    if (!followConsoleRef.current) return
    const scrollToLatest = () => {
      if (!followConsoleRef.current) return
      const consoleOutput = consoleRef.current
      if (consoleOutput) consoleOutput.scrollTop = consoleOutput.scrollHeight
    }
    scrollToLatest()
    const frame = window.requestAnimationFrame(scrollToLatest)
    return () => window.cancelAnimationFrame(frame)
  }, [activeTab, visibleConsoleLines])

  useEffect(() => {
    setActiveLogMatch(0)
  }, [normalizedLogQuery])

  useLayoutEffect(() => {
    if (activeTab !== 'current' || !currentLogMatch) return
    const viewport = consoleRef.current
    if (!viewport) return
    if (virtualizeConsoleLog) {
      const lineHeight = 14 * 1.66
      const position = visibleConsoleLines.indexOf(currentLogMatch)
      viewport.scrollTop = Math.max(0, position * lineHeight - (viewport.clientHeight - lineHeight) / 2)
      virtualConsoleLog.onScroll()
    } else {
      viewport.querySelector(`#build-log-line-${currentLogMatch.index}`)?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [activeTab, currentLogMatch, visibleConsoleLines, virtualConsoleLog.onScroll, virtualizeConsoleLog])

  useEffect(() => {
    if (activeTab !== 'current') return
    const consoleOutput = consoleRef.current
    if (!consoleOutput) return
    const pauseFollowing = () => {
      if (!followConsoleRef.current) return
      followConsoleRef.current = false
      setFollowConsole(false)
    }
    consoleOutput.addEventListener('wheel', pauseFollowing, { passive: true })
    return () => consoleOutput.removeEventListener('wheel', pauseFollowing)
  }, [activeTab, build?.id])

  useEffect(() => {
    const stageName = requestedStageLogRef.current
    if (activeTab !== 'current' || !stageName) return
    scrollToStageLog(stageName)
  }, [activeTab, visibleConsoleLines, virtualConsoleLog.start])

  useEffect(() => {
    if (!window.matchMedia) return
    const media = window.matchMedia('(max-width: 1399px)')
    const updateDesktopWidth = () => setNarrowDesktop(media.matches)
    updateDesktopWidth()
    media.addEventListener?.('change', updateDesktopWidth)
    return () => media.removeEventListener?.('change', updateDesktopWidth)
  }, [])

  const setConsoleFollowing = (next: boolean) => {
    followConsoleRef.current = next
    setFollowConsole(next)
    if (!next) return
    history.reset()
    const scrollToLatest = () => {
      if (!followConsoleRef.current) return
      const consoleOutput = consoleRef.current
      if (consoleOutput) consoleOutput.scrollTop = consoleOutput.scrollHeight
    }
    scrollToLatest()
    window.requestAnimationFrame(scrollToLatest)
  }

  const clearScreenLogs = () => {
    history.clear()
    clearLog()
    setLogQuery('')
    setActiveLogMatch(0)
    setFilterLogMatches(false)
  }

  const scrollToStageLog = (stageName: string) => {
    const stagePattern = new RegExp(`^\\[[^\\]]+\\] \\[${stageName.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\]`)
    const visiblePosition = visibleConsoleLines.findIndex(({ raw }) => stagePattern.test(raw))
    if (visiblePosition < 0) return false
    const logLine = document.getElementById(`build-log-line-${visibleConsoleLines[visiblePosition].index}`)
    if (!logLine) {
      const consoleOutput = consoleRef.current
      if (!consoleOutput) return false
      requestedStageLogRef.current = stageName
      followConsoleRef.current = false
      setFollowConsole(false)
      consoleOutput.scrollTop = visiblePosition * (14 * 1.66)
      virtualConsoleLog.onScroll()
      return true
    }
    requestedStageLogRef.current = null
    followConsoleRef.current = false
    setFollowConsole(false)
    logLine.scrollIntoView({ behavior: 'smooth', block: 'center' })
    return true
  }

  const handleStageLogNavigation = (stageName: string) => {
    if (activeTab === 'current' && scrollToStageLog(stageName)) return
    requestedStageLogRef.current = stageName
    selectTab('current')
  }

  const copyStageName = async (stageName: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(stageName)
      } else {
        const fallback = document.createElement('textarea')
        fallback.value = stageName
        fallback.setAttribute('readonly', '')
        fallback.style.position = 'fixed'
        fallback.style.opacity = '0'
        document.body.append(fallback)
        fallback.select()
        const copied = document.execCommand('copy')
        fallback.remove()
        if (!copied) throw new Error('copy failed')
      }
      dialogs.notify(t('common.copied'), 'success')
    } catch {
      dialogs.notify(t('common.copyFailed'))
    }
  }

  const selectTab = (tab: BuildDetailTab) => {
    const next = new URLSearchParams(searchParams)
    if (tab === 'current') next.delete('tab')
    else next.set('tab', tab)
    setSearchParams(next, { replace: true })
  }

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const current = Math.max(0, tabs.indexOf(document.activeElement as HTMLButtonElement))
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : event.key === 'ArrowRight' ? (current + 1) % tabs.length : (current - 1 + tabs.length) % tabs.length
    const tabOrder: BuildDetailTab[] = ['current', 'problems', 'artifacts']
    const tab = tabOrder[next] || 'current'
    selectTab(tab)
    tabs[next]?.focus()
  }

  const handleStop = async () => {
    if (!await dialogs.confirm(t('builds.stopConfirm'), { title: t('builds.stopTitle'), action: t('builds.stopBuild') })) return
    setStopping(true)
    try {
      await api.stopBuild(buildId)
      reloadBuild()
      reloadTimeline()
      dialogs.notify(t('builds.stopRequested'), 'success')
    } catch (reason: any) {
      dialogs.notify(reason.message || t('common.error'))
    } finally {
      setStopping(false)
    }
  }
  const handleRetry = () => setReplayOpen(true)
  const handlePin = async () => {
    if (!build) return
    setPinning(true)
    try { await api.pinBuild(buildId, !build.pinned); reloadBuild() } catch (reason: any) { dialogs.notify(reason.message || t('common.error')) } finally { setPinning(false) }
  }
  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    setUploading(true)
    try { await api.uploadArtifact(buildId, file); reloadArtifacts() } catch (reason: any) { dialogs.notify(reason.message || t('common.error')) } finally { setUploading(false); if (fileInputRef.current) fileInputRef.current.value = '' }
  }
  const handleLogDownload = async (format: 'txt' | 'json') => {
    const key = `logs-${format}`
    setDownloading(key)
    try {
      await api.downloadBuildLogs(buildId, format)
    } catch (reason: any) {
      dialogs.notify(reason.message || t('builds.downloadFailed'))
    } finally {
      setDownloading(null)
    }
  }
  const handleArtifactDownload = async (artifact: any) => {
    const key = `artifact-${artifact.id}`
    setDownloading(key)
    try {
      await api.downloadArtifact(artifact.id, artifact.name)
      reloadArtifacts()
    } catch (reason: any) {
      dialogs.notify(reason.message || t('builds.downloadFailed'))
    } finally {
      setDownloading(null)
    }
  }

  if (!validBuildId) return <Navigate to="/builds" replace />
  if (loading) return <PageState />
  if (error && !build) return <PageState error={error} onRetry={reloadBuild} />
  if (!build) return null

  const timelineSteps = timeline?.steps || []
  const activeTimelineStep = timelineSteps.find(step => step.status === 'running' || step.status === 'failed' || step.status === 'cancelled')
  const lastStage = activeTimelineStep?.stage || [...rawConsoleLines].reverse().map(line => line.match(/^\[[^\]]+\] \[([^\]]*)\]/)?.[1]).find(Boolean) || t('builds.waiting')
  const progress = timelineProgress(timeline)
  const progressCopy = t('builds.progress')
    .replace('{completed}', String(timeline?.completed_steps || 0))
    .replace('{total}', String(timeline?.total_steps || 0))
    .replace('{percent}', String(progress))
  const parameters = parseParameters(build.parameters)
  const projectName = buildProject?.name || build.project_name || `${t('builds.project')} #${build.project_id}`
  const currentBuildLabel = locale === 'zh-CN'
    ? `${t('builds.currentBuild')}${t('builds.build')}`
    : `${t('builds.currentBuild')} ${t('builds.build')}`
  const currentBuildErrors = [error, logsError, timelineError].filter(Boolean)
  const reloadCurrentBuildData = () => {
    reloadLogs()
    reloadTimeline()
  }
  const stageRailClass = stageRail.length === 0 ? '' : stageRailExpanded ? 'has-expanded-stage-rail' : 'has-collapsed-stage-rail'

  return <>
    <JenkinsHeaderBreadcrumb breadcrumbs={[{ label: projectName, to: `/projects/${build.project_id}` }, { label: `#${build.number}` }]} />
    <section className={`jenkins-run-page ${stageRailClass}`}>
    <div className="jenkins-run-layout">
      <aside className="jenkins-run-side-panel" aria-label={t('builds.build')}>
        <nav className="jenkins-run-tasks">
          <button type="button" className={activeTab === 'current' ? 'active' : ''} onClick={() => selectTab('current')}><Activity />{currentBuildLabel}</button>
          <button type="button" className={activeTab === 'problems' ? 'active' : ''} onClick={() => selectTab('problems')}><AlertTriangle />{t('builds.problems')}</button>
          <button type="button" className={activeTab === 'artifacts' ? 'active' : ''} onClick={() => selectTab('artifacts')}><Package />{t('builds.artifacts')}</button>
          <Link to={`/projects/${build.project_id}/changes?build=${buildId}`}><GitCommitHorizontal />{t('projectDetail.changes')}</Link>
          <Link to={`/builds/${buildId}/logs`}><FileText />{t('builds.logs')}</Link>
          <Link to={`/builds/${buildId}/tests`}><FlaskConical />{t('builds.testReports')}</Link>
          {editable && isFinished && <button type="button" onClick={handleRetry} disabled={retrying || replayOpen} aria-busy={retrying}>{retrying ? <LoaderCircle className="timeline-spinner" /> : <RotateCcw />}{retrying ? t('builds.replaying') : t('builds.replay')}</button>}
          {editable && <button type="button" onClick={handlePin} disabled={pinning} aria-busy={pinning}>{pinning ? <LoaderCircle className="timeline-spinner" /> : build.pinned ? <PinOff /> : <Pin />}{build.pinned ? t('builds.unpin') : t('builds.pin')}</button>}
          {editable && build.status === 'failed' && <Link to={`/projects/${build.project_id}/configure`}><Settings2 />{t('builds.fixProjectSettings')}</Link>}
          {editable && isActive && <button type="button" className="rebuild-action" onClick={handleRetry} disabled={retrying || replayOpen} aria-busy={retrying}>{retrying ? <LoaderCircle className="timeline-spinner" /> : <RotateCcw />}{retrying ? t('builds.replaying') : t('builds.rebuild')}</button>}
          {editable && isActive && <button type="button" className="danger" onClick={handleStop} disabled={stopping} aria-busy={stopping}>{stopping ? <LoaderCircle className="timeline-spinner" /> : <Square />}{stopping ? t('builds.stopping') : t('builds.stopBuild')}</button>}
          <PluginActionLinks location="build.action" projectId={build.project_id} buildId={buildId} buildNumber={build.number} />
        </nav>

        <section className="jenkins-run-side-summary">
          <h2>{t('builds.build')} #{build.number}</h2>
          <dl>
            <div><dt>{t('builds.currentStage')}</dt><dd>{lastStage}</dd></div>
            <div><dt>{t('builds.outputLines')}</dt><dd>{outputLineCount}</dd></div>
            <div><dt>{t('builds.duration')}</dt><dd>{formatDuration(build.duration_ms)}</dd></div>
            <div><dt>{t('builds.trigger')}</dt><dd>{buildTriggerLabel(t, build.trigger)}</dd></div>
          </dl>
        </section>
      </aside>

      <div className="jenkins-run-main" id="overview">
        <header className="jenkins-run-caption">
          <div className="jenkins-run-caption-identity">
            <BuildStatusBadge status={build.status} label={t(`builds.${build.status}`)} />
            <h1>{build.pinned && <Pin size={17} aria-label={t('builds.pinned')} />}{t('builds.build')} #{build.number}<small>({formatDateTime(build.started_at)})</small></h1>
          </div>
          <div className="jenkins-run-controls">
            <Link className="report-action" to={`/builds/${buildId}/tests`}><FlaskConical size={15} />{t('builds.testReports')}</Link>
            {editable && isFinished && <button type="button" onClick={handleRetry} disabled={retrying || replayOpen} aria-busy={retrying}>{retrying ? <LoaderCircle className="timeline-spinner" size={15} /> : <RotateCcw size={15} />}{retrying ? t('builds.replaying') : t('builds.replay')}</button>}
            {editable && isActive && <button type="button" className="rebuild-action" onClick={handleRetry} disabled={retrying || replayOpen} aria-busy={retrying}>{retrying ? <LoaderCircle className="timeline-spinner" size={15} /> : <RotateCcw size={15} />}{retrying ? t('builds.replaying') : t('builds.rebuild')}</button>}
            {editable && isActive && <button type="button" className="danger" onClick={handleStop} disabled={stopping} aria-busy={stopping}>{stopping ? <LoaderCircle className="timeline-spinner" size={15} /> : <Square size={14} />}{stopping ? t('builds.stopping') : t('builds.stopBuild')}</button>}
          </div>
        </header>

        <p className="jenkins-run-description"><strong>{t(`builds.${build.status}`)}</strong>{isExecuting ? ` · ${liveLogStatus}` : ` · ${t('builds.outputComplete')}`}</p>

        <div className="jenkins-run-tabs" role="tablist" aria-label={t('builds.build')} onKeyDown={handleTabKeyDown}>
          <button type="button" role="tab" id="build-tab-current" aria-controls="build-panel-current" aria-selected={activeTab === 'current'} tabIndex={activeTab === 'current' ? 0 : -1} className={activeTab === 'current' ? 'active' : ''} onClick={() => selectTab('current')}><Activity size={15} />{currentBuildLabel}</button>
          <button type="button" role="tab" id="build-tab-problems" aria-controls="build-panel-problems" aria-selected={activeTab === 'problems'} tabIndex={activeTab === 'problems' ? 0 : -1} className={activeTab === 'problems' ? 'active' : ''} onClick={() => selectTab('problems')}><AlertTriangle size={15} />{t('builds.problems')}{problems && <span>{problems.problems.length}</span>}</button>
          <button type="button" role="tab" id="build-tab-artifacts" aria-controls="build-panel-artifacts" aria-selected={activeTab === 'artifacts'} tabIndex={activeTab === 'artifacts' ? 0 : -1} className={activeTab === 'artifacts' ? 'active' : ''} onClick={() => selectTab('artifacts')}><Package size={15} />{t('builds.artifacts')}<span>{(artifacts || []).length}</span></button>
        </div>

        <div className="jenkins-run-tab-panel" id="build-panel-current" role="tabpanel" aria-labelledby="build-tab-current" hidden={activeTab !== 'current'}>
        {currentBuildErrors.length > 0 && <div className="jenkins-run-data-warning" role="alert">
          <span>{currentBuildErrors[0]}</span>
          <button type="button" onClick={reloadCurrentBuildData}>{t('common.retry')}</button>
        </div>}

        <section className="jenkins-run-facts" aria-label={t('builds.build')}>
          <article><span>{t('builds.duration')}</span><strong>{formatDuration(build.duration_ms)}</strong></article>
          <article><span>{t('builds.branch')}</span><strong><GitBranch size={14} />{build.branch || '-'}</strong></article>
          <article><span>{t('builds.commit')}</span><strong className="mono"><GitCommitHorizontal size={14} />{build.commit_sha?.slice(0, 8) || '-'}</strong></article>
          <article><span>{t('builds.trigger')}</span><strong>{buildTriggerLabel(t, build.trigger)}</strong></article>
          <article><span>{t('builds.started')}</span><strong>{formatDateTime(build.started_at)}</strong></article>
          <article><span>{t('builds.finished')}</span><strong>{formatDateTime(build.finished_at)}</strong></article>
          {(build.agent_id || build.agent_requirements) && <article><span>{t('builds.agent')}</span><strong><UserRound size={14} />{build.agent_id ? `#${build.agent_id}` : t('builds.ruleBased')}</strong></article>}
          {build.retried_from && <article><span>{t('builds.retriedFrom')}</span><strong><Link to={`/builds/${build.retried_from}`}>ID {build.retried_from}</Link></strong></article>}
          {build.wait_dependency_on && <article><span>{t('builds.waitingForBuild')}</span><strong><Link to={`/builds/${build.wait_dependency_on}`}>ID {build.wait_dependency_on}</Link></strong></article>}
        </section>

        {build.status === 'pending_approval' && build.approval && <BuildApprovalPanel buildId={buildId} approval={build.approval} onResolved={() => { reloadBuild(); reloadTimeline(); reloadLogs() }} />}

        {parameters.length > 0 && <section className="detail-panel build-parameters-panel jenkins-run-section">
          <header><div><SlidersHorizontal size={17} /><h2>{t('builds.parameters')}</h2><span>{parameters.length}</span></div></header>
          <dl>{parameters.map(([name, value]) => <div key={name}><dt>{name}</dt><dd><code>{parameterValue(name, value)}</code></dd></div>)}</dl>
        </section>}

        <section className="jenkins-run-section jenkins-console-section" id="console">
          <header className="jenkins-run-section-heading">
            <h2><FileText size={20} />{t('builds.logs')}</h2>
            <Link className="open-log-action secondary-command" to={`/builds/${buildId}/logs`} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />{t('builds.openStandaloneLogs')}</Link>
          </header>
          <div className="jenkins-console-controls">
            <label className="jenkins-console-search"><Search size={14} /><input value={logQuery} onChange={event => { const next = event.target.value; setLogQuery(next); if (next.trim()) setConsoleFollowing(false) }} placeholder={t('builds.searchLogs')} aria-label={t('builds.searchLogs')} /><span aria-live="polite">{searching ? t('builds.searchingLogs') : normalizedLogQuery ? t('builds.matchProgress').replace('{current}', logMatches.length ? String(Math.min(activeLogMatch + 1, logMatches.length)) : '0').replace('{total}', String(logMatches.length)) : ''}</span></label>
            <button type="button" className="clear-screen" onClick={clearScreenLogs} disabled={!displayedLog} aria-label={t('builds.clearScreenLogs')} title={t('builds.clearScreenLogs')}><Eraser size={14} />{t('builds.clearScreenLogs')}</button>
            <button type="button" className={`filter-action ${filterLogMatches ? 'selected' : ''}`} onClick={() => setFilterLogMatches(current => !current)} disabled={!normalizedLogQuery} aria-pressed={filterLogMatches} aria-label={t('builds.filterLogMatches')} title={t('builds.filterLogMatches')}><Filter size={14} />{t('builds.filterLogMatches')}</button>
            {isActive && <button type="button" className={`follow-action ${followConsole ? 'selected' : ''}`} aria-pressed={followConsole} onClick={() => setConsoleFollowing(!followConsole)}>{followConsole ? <Pause size={14} /> : <Play size={14} />}{followConsole ? t('builds.pauseFollow') : t('builds.resumeFollow')}</button>}
            <button type="button" className={`colorize-action ${colorizeLogs ? 'selected' : ''}`} aria-label={t('builds.colorizeLogs')} title={t('builds.colorizeLogs')} aria-pressed={colorizeLogs} onClick={() => setColorizeLogs(current => { const next = !current; writeLogTonePreference(next); return next })}><Palette size={14} />{t('builds.colorizeLogs')}</button>
            <button type="button" className="download-action" onClick={() => handleLogDownload('txt')} disabled={downloading !== null} aria-busy={downloading === 'logs-txt'}>{downloading === 'logs-txt' ? <LoaderCircle className="timeline-spinner" size={15} /> : <Download size={15} />}{downloading === 'logs-txt' ? t('builds.downloading') : t('builds.downloadText')}</button>
          </div>
          <LogLevelFilters hiddenLevels={hiddenLevels} onToggle={level => { toggleLevel(level); setActiveLogMatch(0) }} />
          <BuildLogHistory history={history} lineCount={consoleLines.length} onLatest={() => setConsoleFollowing(true)} onLoad={() => {
            setConsoleFollowing(false)
            void history.loadOlder()
          }} />
          {logsResp?.truncated && logsResp.archive_bytes && <div className="jenkins-console-retention-warning" role="status">{t('builds.logArchiveTruncated')}</div>}
          {logsResp?.truncated && !logsResp.archive_bytes && <div className="jenkins-console-retention-warning" role="status">{t('builds.logTruncated').replace('{count}', String(logsResp.retention_characters || 1_000_000))}</div>}
          {!logsResp?.archive_bytes && logsResp?.window_truncated && <div className="jenkins-console-retention-warning" role="status">{t('builds.logWindowed').replace('{lines}', String(logsResp.window_lines || BUILD_LOG_WINDOW_MAX_LINES)).replace('{characters}', String(logsResp.window_characters || BUILD_LOG_WINDOW_MAX_CHARACTERS))}</div>}
          <pre ref={consoleRef} className={`jenkins-console-output ${colorizeLogs ? 'log-tones-enabled' : ''}`} id="out" role="region" aria-label={t('builds.logs')} tabIndex={0} onScroll={() => {
            virtualConsoleLog.onScroll()
            const consoleOutput = consoleRef.current
            if (!consoleOutput) return
            if (followConsoleRef.current && !isNearLogBottom(consoleOutput)) setConsoleFollowing(false)
            if (!followConsoleRef.current && !normalizedLogQuery && consoleOutput.scrollTop <= LOG_HISTORY_PREFETCH_DISTANCE && !history.error) void history.loadOlder()
          }}>
            {virtualizeConsoleLog && <span className="jenkins-console-spacer" style={{ height: `${virtualConsoleLog.offsetTop}px` }} aria-hidden="true" />}
            {renderedConsoleLines.map(({ line, index, tone }) => <span id={`build-log-line-${index}`} className={`jenkins-console-line ${colorizeLogs ? tone : ''} ${currentLogMatch?.index === index ? 'active-match' : ''}`} key={index}>{line ? highlightLogLine(line, normalizedLogQuery) : '\u00a0'}</span>)}
            {virtualizeConsoleLog && <span className="jenkins-console-spacer" style={{ height: `${Math.max(0, virtualConsoleLog.totalHeight - virtualConsoleLog.end * (14 * 1.66))}px` }} aria-hidden="true" />}
            {!visibleConsoleLines.length && (logsLoading ? t('common.loading')
              : consoleLines.length ? t('builds.noMatchingLogLines')
              : isActive ? t('builds.waitingForLogs') : t('builds.noLogs'))}
          </pre>
          {isExecuting && <div className="jenkins-console-progress" role="status" aria-live="polite">{followConsole ? <LoaderCircle className="timeline-spinner" size={16} /> : <Pause size={16} />}{followConsole ? liveLogStatus : t('builds.followPaused')}</div>}
        </section>
        </div>
        <div className="jenkins-run-tab-panel jenkins-problems-tab-panel" id="build-panel-problems" role="tabpanel" aria-labelledby="build-tab-problems" hidden={activeTab !== 'problems'}>
          <BuildProblemsPanel
            buildId={buildId}
            projectId={build.project_id}
            report={problems}
            loading={problemsPending}
            error={problemsError}
            editable={editable}
            retrying={retrying}
            onRetry={handleRetry}
            onReload={reloadProblems}
          />
        </div>
        <div className="jenkins-run-tab-panel jenkins-artifact-tab-panel" id="build-panel-artifacts" role="tabpanel" aria-labelledby="build-tab-artifacts" hidden={activeTab !== 'artifacts'}>
        {artifactsError && <div className="jenkins-run-data-warning" role="alert"><span>{artifactsError}</span><button type="button" onClick={reloadArtifacts}>{t('common.retry')}</button></div>}
        <section className="detail-panel artifacts-panel jenkins-run-section" id="artifacts"><header><div><Package size={17} /><h2>{t('builds.artifacts')}</h2><span>{(artifacts || []).length}</span></div>{editable && <><input ref={fileInputRef} type="file" onChange={handleUpload} disabled={uploading} className="visually-hidden" id="artifact-upload" /><label htmlFor="artifact-upload" className={`jenkins-artifact-upload ${uploading ? 'is-disabled' : ''}`}><Upload size={15} />{uploading ? t('builds.uploading') : t('builds.uploadArtifact')}</label></>}</header>
          {artifactsLoading ? <p className="detail-empty" role="status">{t('common.loading')}</p> : !artifacts?.length ? !artifactsError && <p className="detail-empty">{t('builds.noArtifacts')}</p> : <div className="operations-table-wrap"><table className="operations-table"><thead><tr><th>{t('builds.name')}</th><th>{t('builds.size')}</th><th>{t('builds.downloads')}</th><th aria-label={t('builds.download')} /></tr></thead><tbody>{(artifacts || []).map((artifact: any) => <tr key={artifact.id}><td><strong>{artifact.name}</strong></td><td className="muted-cell">{formatSize(artifact.size)}</td><td className="muted-cell">{artifact.download_count || artifact.downloads || 0}</td><td><button type="button" onClick={() => handleArtifactDownload(artifact)} disabled={downloading !== null} aria-busy={downloading === `artifact-${artifact.id}`} className="table-link">{downloading === `artifact-${artifact.id}` ? <LoaderCircle className="timeline-spinner" size={14} /> : <Download size={14} />}{downloading === `artifact-${artifact.id}` ? t('builds.downloading') : t('builds.download')}</button></td></tr>)}</tbody></table></div>}
        </section>
        </div>
      </div>
    {stageRail.length > 0 && <aside className={`build-stage-rail ${stageRailExpanded ? 'is-expanded' : 'is-collapsed'}`} aria-label={t('builds.timeline')}>
      <header>
        {stageRailExpanded && <strong>{progressCopy}</strong>}
        <button type="button" className="build-stage-rail-toggle" onClick={() => setStageRailPreference(!stageRailExpanded)} aria-expanded={stageRailExpanded} aria-label={stageRailExpanded ? t('builds.collapseStages') : t('builds.expandStages')} title={stageRailExpanded ? t('builds.collapseStages') : t('builds.expandStages')}>
          {stageRailExpanded ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
        </button>
      </header>
      {stageRailExpanded && <ol>
        {stageRail.map(stage => {
          const stageName = stage.name
          return <li key={stageName} className={stage.status}>
            <button type="button" className="build-stage-rail-item" onClick={() => handleStageLogNavigation(stageName)} aria-current={stage.status === 'running' ? 'step' : undefined} title={stageName}>
              <span className="build-stage-rail-status"><TimelineStatusIcon status={stage.status} /></span>
              <span>{stageName}</span>
            </button>
            <button type="button" className="build-stage-rail-copy" onClick={() => copyStageName(stageName)} aria-label={`${t('common.copy')} ${stageName}`} title={t('common.copy')}><Copy size={14} /></button>
          </li>
        })}
      </ol>}
    </aside>}
    </div>
    </section>
    {replayOpen && <ReplayBuildDialog
      target={{ id: buildId, number: build.number, projectId: build.project_id, projectName, branch: build.branch, parameters: build.parameters }}
      onBusyChange={setRetrying}
      onClose={() => setReplayOpen(false)}
      onReplayed={replayedID => { setReplayOpen(false); navigate(`/builds/${replayedID}`) }}
    />}
  </>
}
