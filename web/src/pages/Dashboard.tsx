import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Folder, GripVertical, HardDrive, LoaderCircle, Play, Plus, RefreshCw, Search, Star, Trash2, X } from 'lucide-react'
import { FiEdit2 } from 'react-icons/fi'
import { IoLogoGithub } from 'react-icons/io5'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { canEdit } from '../authz'
import { dialogs } from '../components/AppDialogs'
import JenkinsHomeRail from '../components/JenkinsHomeRail'
import { ModalDialog } from '../components/ModalDialog'
import { PageState } from '../components/PageState'
import ProjectGroupsDialog from '../components/ProjectGroupsDialog'
import { useApi, useVisiblePolling } from '../hooks'
import { useI18n } from '../i18n'
import { buildStatusLabel, buildStatusTone } from '../lib/buildPresentation'
import { formatDateTime } from '../lib/dateTime'
import { formatDuration } from '../lib/durationPresentation'
import { projectGroupDashboardPath, sortProjectGroups, type ProjectGroup } from '../lib/projectGroups'
import { useJenkinsBuildFlow } from './projectBuildFlow'
import { beginProjectDetailNavigation, preloadProjectDetail } from './projectDetailLoader'

const ACTIVE_BUILD_STATUSES = new Set(['running', 'pending', 'pending_approval', 'queued'])
const ACTIVE_REFRESH_INTERVAL_MS = 2_000
const IDLE_REFRESH_INTERVAL_MS = 15_000
const STORAGE_REFRESH_INTERVAL_MS = 30_000
const PROJECT_URL = 'https://github.com/neko233-com/buildworld'
type GroupContextMenu = {
  group: ProjectGroup
  x: number
  y: number
}

function BuildReference({ build, emptyLabel }: { build?: any; emptyLabel: string }) {
  if (!build) return <span className="jenkins-empty-value">{emptyLabel}</span>
  const started = formatDateTime(build.started_at)
  return <span className="jenkins-build-reference">
    <Link to={`/builds/${build.id}`}>#{build.number}</Link>
    <small title={started}>{started}</small>
  </span>
}

function LatestBuildStatus({ build, emptyLabel }: { build?: any; emptyLabel: string }) {
  const { t } = useI18n()
  if (!build) return <span className="jenkins-latest-build-empty jenkins-empty-value">{emptyLabel}</span>
  const label = buildStatusLabel(t, build.status)
  const tone = buildStatusTone(build.status)
  return <span className={`jenkins-latest-build ${tone}`} aria-label={`${t('dashboard.latestBuildStatus')}: ${label}`}>
    <span className={`jenkins-status-orb ${tone}`} role="img" aria-label={label} title={label} />
    <span className="jenkins-latest-build-info">
      <Link to={`/builds/${build.id}`}>#{build.number}</Link>
      <small>{label}</small>
    </span>
  </span>
}

function formatBytes(value: number, locale: string) {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const unitIndex = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  const amount = value / 1024 ** unitIndex
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: amount >= 100 ? 0 : 1 }).format(amount)} ${units[unitIndex]}`
}

function StorageMonitor() {
  const { t, locale } = useI18n()
  const { data, loading, error, reload, poll } = useApi(api.getStorageUsage)
  useVisiblePolling(poll, STORAGE_REFRESH_INTERVAL_MS)

  if (loading) return <section className="jenkins-storage-monitor loading" aria-label={t('dashboard.diskUsage')} aria-busy="true">
    <HardDrive size={17} aria-hidden="true" />
    <span>{t('dashboard.diskLoading')}</span>
  </section>
  if (error || !data) return <section className="jenkins-storage-monitor error" role="alert">
    <AlertTriangle size={17} aria-hidden="true" />
    <span>{t('dashboard.diskUnavailable')}</span>
    <button type="button" onClick={reload}><RefreshCw size={13} aria-hidden="true" />{t('common.retry')}</button>
  </section>

  const usedPercent = Math.min(100, Math.max(0, data.used_percent))
  const tone = usedPercent >= 90 ? 'critical' : usedPercent >= 75 ? 'warning' : 'normal'
  const roundedPercent = Math.round(usedPercent)
  return <section className={`jenkins-storage-monitor ${tone}`} aria-label={t('dashboard.diskUsage')}>
    <div className="jenkins-storage-summary">
      <span><HardDrive size={17} aria-hidden="true" /><strong>{t('dashboard.diskUsage')}</strong><small>{data.executor} · {data.volume}</small></span>
      <b>{roundedPercent}%</b>
    </div>
    <progress max={100} value={usedPercent} aria-label={`${t('dashboard.diskUsed')} ${roundedPercent}%`} />
    <div className="jenkins-storage-detail">
      <span>{t('dashboard.diskUsed')} <strong>{formatBytes(data.used_bytes, locale)}</strong></span>
      <span>{t('dashboard.diskFree')} <strong>{formatBytes(data.free_bytes, locale)}</strong></span>
      <span>{t('dashboard.diskTotal')} <strong>{formatBytes(data.total_bytes, locale)}</strong></span>
    </div>
  </section>
}

function ProjectFooter() {
  const { t } = useI18n()
  const [today, setToday] = useState(() => new Date())

  useEffect(() => {
    const timer = window.setInterval(() => setToday(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  return <footer className="jenkins-project-footer">
    <time dateTime={today.toISOString()}>{formatDateTime(today)}</time>
    <span aria-hidden="true">·</span>
    <span>{t('dashboard.projectStatement')}</span>
    <span aria-hidden="true">·</span>
    <a href={PROJECT_URL} target="_blank" rel="noreferrer">
      <IoLogoGithub aria-hidden="true" />
      <span>github.com/neko233-com/buildworld</span>
    </a>
  </footer>
}

export default function Dashboard() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const editable = canEdit()
  const [searchParams] = useSearchParams()
  const groupParam = searchParams.get('group')
  const favoritesView = groupParam === null && searchParams.get('view') === 'favorites'
  const [searchInput, setSearchInput] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const search = useDeferredValue(searchInput.trim().toLowerCase())
  const [projectOrder, setProjectOrder] = useState<number[]>([])
  const [draggingID, setDraggingID] = useState<number | null>(null)
  const [reordering, setReordering] = useState(false)
  const [deleting, setDeleting] = useState<number | null>(null)
  const [flagBusy, setFlagBusy] = useState<{ id: number; flag: 'favorite' } | null>(null)
  const [building, setBuilding] = useState<number | null>(null)
  const groupMenuRef = useRef<HTMLDivElement>(null)
  const groupOriginRef = useRef<HTMLButtonElement | null>(null)
  const [groupToEdit, setGroupToEdit] = useState<ProjectGroup | null>(null)
  const [groupsOpen, setGroupsOpen] = useState(false)
  const [groupContextMenu, setGroupContextMenu] = useState<GroupContextMenu | null>(null)
  const [groupPendingDeletion, setGroupPendingDeletion] = useState<ProjectGroup | null>(null)
  const [deleteGroupProjects, setDeleteGroupProjects] = useState(false)
  const [deletingGroup, setDeletingGroup] = useState<number | null>(null)
  const { data: projectData, loading, error, reload: reloadProjects, poll: pollProjects } = useApi(api.listProjects)
  const { data: groupData, error: groupsError, reload: reloadGroups, poll: pollGroups } = useApi(api.listProjectGroups)
  const { data: overviews, error: overviewsError, reload: reloadOverviews, poll: pollOverviews } = useApi(api.listProjectBuildOverviews)
  const { start } = useJenkinsBuildFlow(navigate)
  const hasActiveBuilds = overviews?.some(overview => ACTIVE_BUILD_STATUSES.has(overview.latest?.status || ''))
  const reload = useCallback(async () => {
    await Promise.all([reloadProjects(), reloadGroups(), reloadOverviews()])
  }, [reloadProjects, reloadGroups, reloadOverviews])
  const pollMetadata = useCallback(() => {
    void pollProjects()
    void pollGroups()
  }, [pollGroups, pollProjects])

  useVisiblePolling(pollOverviews, hasActiveBuilds ? ACTIVE_REFRESH_INTERVAL_MS : IDLE_REFRESH_INTERVAL_MS)
  useVisiblePolling(pollMetadata, reordering ? null : IDLE_REFRESH_INTERVAL_MS)

  useEffect(() => {
    if (projectData && !reordering) setProjectOrder(projectData.map(project => project.id))
  }, [projectData, reordering])

  useEffect(() => {
    if (groupParam === null || !groupData || groupData.some(group => String(group.id) === groupParam)) return
    navigate('/', { replace: true })
  }, [groupData, groupParam, navigate])

  useEffect(() => {
    if (!groupContextMenu) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.jenkins-group-context-menu')) return
      setGroupContextMenu(null)
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setGroupContextMenu(null)
        groupOriginRef.current?.focus()
      }
    }
    groupMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', dismissOnEscape)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', dismissOnEscape)
    }
  }, [groupContextMenu])

  const projects = useMemo(() => (projectData || []).map(project => ({
    ...project, name: String(project.name || '').trim() || `#${project.id}`,
  })), [projectData])
  const groups = useMemo(() => sortProjectGroups(groupData || []), [groupData])
  const overviewsByProject = useMemo(() => new Map((overviews || []).map(overview => [overview.project_id, overview])), [overviews])

  const views = [
    { path: '/', label: t('common.all'), group: undefined, favorite: false },
    { path: '/?view=favorites', label: t('dashboard.favorites'), group: undefined, favorite: true },
    ...groups.map(group => ({ path: projectGroupDashboardPath(group.id), label: group.name, group, favorite: false })),
  ]
  const selectedPath = groupParam !== null ? '/?group=' + groupParam : favoritesView ? '/?view=favorites' : '/'
  const tags = useMemo(() => [...new Map<string, string>(projects.flatMap(project =>
    (project.tags || []).map((tag: string): [string, string] => [tag.toLowerCase(), tag]),
  )).entries()].sort(([, left], [, right]) => left.localeCompare(right)), [projects])
  const searchTokens = search ? search.split(/\s+/) : []
  const orderIndex = new Map(projectOrder.map((id, index) => [id, index]))
  const visibleProjects = projects.filter(project => {
    if (groupParam !== null && String(project.group_id) !== groupParam) return false
    if (favoritesView && !project.favorite) return false
    const projectTags: string[] = project.tags || []
    if (selectedTags.some(tag => !projectTags.some(value => value.toLowerCase() === tag))) return false
    if (!searchTokens.length) return true
    const searchable = [project.id, project.name, project.description, project.repo_type,
      project.repo_url, project.default_branch, ...projectTags].join(' ').toLowerCase()
    return searchTokens.every(token => searchable.includes(token))
  }).sort((left, right) => (orderIndex.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (orderIndex.get(right.id) ?? Number.MAX_SAFE_INTEGER))

  const toggleFavorite = async (project: any) => {
    const flag = 'favorite' as const
    setFlagBusy({ id: project.id, flag })
    try {
      await api.setProjectFlags(
        project.id,
        !project.favorite,
        Boolean(project.quick_access),
      )
      reload()
    } catch (reason: any) {
      dialogs.notify(reason.message || t('common.error'))
    } finally {
      setFlagBusy(null)
    }
  }

  const handleBuild = async (project: any) => {
    setBuilding(project.id)
    try {
      await start(project)
    } catch (reason: any) {
      dialogs.notify(reason.message || t('projects.buildFailed'))
    } finally {
      setBuilding(null)
    }
  }

  const persistVisibleOrder = async (nextVisibleIDs: number[]) => {
    if (reordering) return
    const previousOrder = projectOrder.length ? projectOrder : projects.map(project => project.id)
    const visibleIDs = new Set(visibleProjects.map(project => project.id))
    let visibleIndex = 0
    const nextOrder = previousOrder.map(id => visibleIDs.has(id) ? nextVisibleIDs[visibleIndex++] : id)
    setProjectOrder(nextOrder)
    setReordering(true)
    try {
      await api.reorderProjects(nextOrder)
      await reload()
    } catch (reason: any) {
      setProjectOrder(previousOrder)
      dialogs.notify(reason.message || t('dashboard.reorderFailed'))
    } finally {
      setReordering(false)
    }
  }

  const moveProject = (projectID: number, direction: -1 | 1) => {
    const visibleIDs = visibleProjects.map(project => project.id)
    const from = visibleIDs.indexOf(projectID)
    const to = from + direction
    if (from < 0 || to < 0 || to >= visibleIDs.length) return
    const next = [...visibleIDs]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    void persistVisibleOrder(next)
  }

  const dropProject = (targetID: number) => {
    if (!editable || reordering || draggingID === null || draggingID === targetID) return
    const next = visibleProjects.map(project => project.id)
    const from = next.indexOf(draggingID)
    const to = next.indexOf(targetID)
    if (from < 0 || to < 0) return
    next.splice(from, 1)
    next.splice(to, 0, draggingID)
    setDraggingID(null)
    void persistVisibleOrder(next)
  }

  const deleteProject = async (project: any) => {
    if (!await dialogs.confirm(`${project.name}\n\n${t('projects.deleteConfirm')}`, {
      title: t('projects.removeTitle'),
      action: t('projects.delete'),
    })) return
    setDeleting(project.id)
    try {
      await api.deleteProject(project.id)
      dialogs.notify(`${project.name} · ${t('projects.deleted')}`, 'success')
      await reload()
    } catch (reason: any) {
      dialogs.notify(reason.message || t('projects.removeFailed'))
    } finally {
      setDeleting(null)
    }
  }

  const openGroupDeletion = (group: ProjectGroup) => {
    setGroupContextMenu(null)
    setDeleteGroupProjects(false)
    setGroupPendingDeletion(group)
  }

  const deleteGroup = async () => {
    const group = groupPendingDeletion
    if (!group || deletingGroup !== null) return
    setDeletingGroup(group.id)
    try {
      await api.deleteProjectGroup(group.id, deleteGroupProjects)
      if (groupParam === String(group.id)) navigate('/', { replace: true })
      setGroupPendingDeletion(null)
      dialogs.notify(t(deleteGroupProjects ? 'projectGroups.deletedWithProjects' : 'projectGroups.deleted'), 'success')
      await reload()
    } catch (reason: any) {
      dialogs.notify(reason.message || t('projectGroups.deleteFailed'))
    } finally {
      setDeletingGroup(null)
    }
  }

  return <section className="jenkins-home">
    <h1 className="sr-only">{t('nav.dashboard')}</h1>
    <JenkinsHomeRail />
    <div className="jenkins-home-main">
      <StorageMonitor />
      {projectData && error && <div className="build-history-inline-error" role="alert"><span>{error}</span><button type="button" onClick={reloadProjects}>{t('common.retry')}</button></div>}
      {groupsError && <div className="build-history-inline-error" role="alert"><span>{groupsError}</span><button type="button" onClick={reloadGroups}>{t('common.retry')}</button></div>}
      {overviewsError && <div className="build-history-inline-error" role="alert"><span>{overviewsError}</span><button type="button" onClick={reloadOverviews}>{t('common.retry')}</button></div>}
      <div className="jenkins-home-toolbar">
        <nav className="jenkins-view-tabs" aria-label={t('nav.dashboard')}>
          {views.map(view => <button key={view.path} type="button" className={[view.path === selectedPath && 'active', view.favorite && 'jenkins-view-favorites'].filter(Boolean).join(' ')} aria-pressed={view.path === selectedPath} aria-haspopup={view.group && editable ? 'menu' : undefined} onClick={() => {
            if (view.path === '/') {
              setSearchInput('')
              setSelectedTags([])
            }
            navigate(view.path)
          }} onContextMenu={event => {
            if (!editable || !view.group) return
            event.preventDefault()
            groupOriginRef.current = event.currentTarget
            setGroupContextMenu({ group: view.group, x: event.clientX, y: event.clientY })
          }} onKeyDown={event => {
            if (!editable || !view.group || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            groupOriginRef.current = event.currentTarget
            setGroupContextMenu({ group: view.group, x: rect.left, y: rect.bottom + 4 })
          }}>{view.favorite && <Star size={12} fill="currentColor" aria-hidden="true" />}{view.label}</button>)}
          {editable && <button type="button" className="jenkins-view-add" aria-label={t('projectGroups.newGroup')} title={t('projectGroups.newGroup')} onClick={() => { setGroupToEdit(null); setGroupsOpen(true) }}><Plus size={15} /></button>}
        </nav>
        <div className="jenkins-project-filters">
          {tags.length > 0 && <details className="jenkins-project-tag-filters">
            <summary>{t('projects.filterTags')}{selectedTags.length ? ' (' + selectedTags.length + ')' : ''}</summary>
            <div className="project-tag-filter">
              {tags.map(([key, tag]) => <button key={key} type="button" className={selectedTags.includes(key) ? 'active' : ''} aria-pressed={selectedTags.includes(key)} onClick={() => {
                setSelectedTags(current => current.includes(key) ? current.filter(value => value !== key) : [...current, key])
              }}>{tag}</button>)}
              {selectedTags.length > 0 && <button type="button" aria-label={t('projects.clearTagFilters')} onClick={() => setSelectedTags([])}><X size={14} /></button>}
            </div>
          </details>}
          <label className="project-list-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" value={searchInput} onChange={event => setSearchInput(event.target.value)} aria-label={t('projects.searchPlaceholder')} placeholder={t('projects.searchPlaceholder')} />
          </label>
        </div>
      </div>

      {!projectData && (loading || error) ? <PageState error={error} onRetry={reloadProjects} /> : <div className="jenkins-job-table-wrap" aria-busy={!overviews && !overviewsError}>
        <table className="jenkins-job-table">
          <thead><tr>
            <th className="jenkins-id-column"><span aria-label={t('projects.identifier')}>ID</span></th>
            <th className="jenkins-status-column"><span aria-label={t('projects.status')}>S</span></th>
            <th className="jenkins-name-column">{t('projects.name')}</th>
            <th>{t('dashboard.latestBuildStatus')}</th>
            <th>{t('projectDetail.lastSuccessfulBuild')}</th>
            <th>{t('projectDetail.lastFailedBuild')}</th>
            <th>{t('builds.duration')}</th>
            <th>{t('projects.actions')}</th>
          </tr></thead>
          <tbody>
            {!visibleProjects.length && <tr><td className="jenkins-job-empty" colSpan={8}><Folder size={20} /><span>{t(search ? 'projects.noSearchMatches' : selectedTags.length ? 'projects.noTagMatches' : 'common.noData')}</span></td></tr>}
            {visibleProjects.map((project: any, projectIndex) => {
              const overview = overviewsByProject.get(project.id)
              const latest = overview?.latest
              const lastSuccess = overview?.last_success
              const lastFailure = overview?.last_failure
              const status = latest ? buildStatusTone(latest.status) : 'cancelled'
              const statusLabel = latest ? buildStatusLabel(t, latest.status) : t('dashboard.noBuilds')
              const buildLabel = t('projects.build')
              return <tr
                key={project.id}
                className={draggingID === project.id ? 'dragging' : ''}
                onDragOver={event => {
                  if (!editable || reordering) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                }}
                onDrop={event => {
                  event.preventDefault()
                  dropProject(project.id)
                }}
              >
                <td className="jenkins-project-id"><div><span className="jenkins-project-id-values"><span className="jenkins-project-sequence" title={`${t('projects.sequence')} ${projectIndex + 1}`}>{projectIndex + 1}</span><span className="jenkins-project-id-value">{project.id}</span></span>{editable && <button
                  type="button"
                  className="jenkins-project-drag"
                  draggable={!reordering}
                  disabled={reordering}
                  aria-label={`${t('dashboard.dragProject')} ${project.name}`}
                  title={t('dashboard.dragProject')}
                  onDragStart={event => {
                    setDraggingID(project.id)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', String(project.id))
                  }}
                  onDragEnd={() => setDraggingID(null)}
                ><GripVertical size={14} /></button>}</div></td>
                <td><span className={`jenkins-status-orb ${status}`} role="img" aria-label={statusLabel} title={statusLabel} /></td>
                <td><Link className="jenkins-job-name" title={project.description ? `${project.name}\n${project.description}` : project.name} to={`/projects/${project.id}`} onMouseEnter={preloadProjectDetail} onFocus={preloadProjectDetail} onClick={event => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) beginProjectDetailNavigation(project.id) }}><span><strong>{project.name}</strong>{project.description && <small className="jenkins-dashboard-project-description">{project.description}</small>}{project.default_branch && project.default_branch.trim().toLowerCase() !== 'main' && <small className="jenkins-job-branch">{project.default_branch}</small>}</span></Link></td>
                <td><LatestBuildStatus build={latest} emptyLabel={t('projectDetail.none')} /></td>
                <td><BuildReference build={lastSuccess} emptyLabel={t('projectDetail.none')} /></td>
                <td><BuildReference build={lastFailure} emptyLabel={t('projectDetail.none')} /></td>
                <td className="jenkins-duration">{formatDuration(latest?.duration_ms)}</td>
                <td><div className="jenkins-row-actions">
                  <button type="button" className={project.favorite ? 'active' : ''} disabled={flagBusy !== null} aria-busy={flagBusy?.id === project.id && flagBusy?.flag === 'favorite'} aria-label={`${project.favorite ? t('projects.unfavorite') : t('projects.favorite')} ${project.name}`} title={project.favorite ? t('projects.unfavorite') : t('projects.favorite')} onClick={() => toggleFavorite(project)}>{flagBusy?.id === project.id && flagBusy?.flag === 'favorite' ? <LoaderCircle className="timeline-spinner" size={15} /> : <Star size={15} />}</button>
                  {editable && <button type="button" disabled={reordering || projectIndex === 0} aria-label={`${t('buildQueue.moveUp')} ${project.name}`} title={t('buildQueue.moveUp')} onClick={() => moveProject(project.id, -1)}><ArrowUp size={15} /></button>}
                  {editable && <button type="button" disabled={reordering || projectIndex === visibleProjects.length - 1} aria-label={`${t('buildQueue.moveDown')} ${project.name}`} title={t('buildQueue.moveDown')} onClick={() => moveProject(project.id, 1)}><ArrowDown size={15} /></button>}
                  {editable && <button type="button" disabled={building !== null || project.enabled === false} aria-busy={building === project.id} aria-label={`${buildLabel} ${project.name}`} title={project.enabled === false ? t('common.disabled') : buildLabel} onClick={() => handleBuild(project)}>{building === project.id ? <LoaderCircle className="timeline-spinner" size={15} /> : <Play size={15} />}</button>}
                  {editable && <button type="button" className="danger" disabled={deleting !== null} aria-busy={deleting === project.id} aria-label={`${t('projects.delete')} ${project.name}`} title={t('projects.delete')} onClick={() => deleteProject(project)}>{deleting === project.id ? <LoaderCircle className="timeline-spinner" size={15} /> : <Trash2 size={15} />}</button>}
                </div></td>
              </tr>
            })}
          </tbody>
        </table>
      </div>}

      <ProjectFooter />
    </div>
    {groupContextMenu && <div ref={groupMenuRef} className="jenkins-group-context-menu" role="menu" onKeyDown={event => {
      const items = Array.from(groupMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') || [])
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
        items[next]?.focus()
      } else if (event.key === 'Tab') setGroupContextMenu(null)
    }} aria-label={groupContextMenu.group.name} style={{ left: `min(${groupContextMenu.x}px, calc(100vw - 220px))`, top: `min(${groupContextMenu.y}px, calc(100dvh - 100px))` }}>
      <button type="button" role="menuitem" onClick={() => { setGroupToEdit(groupContextMenu.group); setGroupContextMenu(null); setGroupsOpen(true) }}><FiEdit2 size={15} />{t('projectGroups.renameGroup')}</button>
      <button type="button" role="menuitem" className="danger" onClick={() => openGroupDeletion(groupContextMenu.group)}><Trash2 size={15} />{t('projectGroups.deleteGroup')}</button>
    </div>}
    {groupPendingDeletion && <ModalDialog className="project-group-delete-dialog" ariaLabel={t('projectGroups.deleteTitle')} busy={deletingGroup !== null} onClose={() => { if (deletingGroup === null) setGroupPendingDeletion(null) }}>
      <header><div><Trash2 size={18} /><div><h2>{t('projectGroups.deleteTitle')}</h2><p>{t('projectGroups.deleteConfirm').replace('{name}', groupPendingDeletion.name)}</p></div></div><button type="button" onClick={() => setGroupPendingDeletion(null)} disabled={deletingGroup !== null} title={t('common.close')} aria-label={t('common.close')}><X size={18} /></button></header>
      <div className="project-group-delete-dialog-body">
        <p>{t('projectGroups.deleteMoveToAll').replace('{count}', String(projects.filter(project => project.group_id === groupPendingDeletion.id).length))}</p>
        <label><input type="checkbox" name="delete-group-projects" checked={deleteGroupProjects} disabled={deletingGroup !== null} onChange={event => setDeleteGroupProjects(event.target.checked)} />{t('projectGroups.deleteProjectsOption').replace('{count}', String(projects.filter(project => project.group_id === groupPendingDeletion.id).length))}</label>
        {deleteGroupProjects && <p className="warning">{t('projectGroups.deleteProjectsWarning')}</p>}
      </div>
      <footer><button type="button" className="secondary-command" disabled={deletingGroup !== null} onClick={() => setGroupPendingDeletion(null)}>{t('common.cancel')}</button><button type="button" className="danger-command" disabled={deletingGroup !== null} aria-busy={deletingGroup !== null} onClick={() => void deleteGroup()}>{deletingGroup !== null ? <LoaderCircle className="timeline-spinner" size={15} /> : <Trash2 size={15} />}{t('common.delete')}</button></footer>
    </ModalDialog>}
    {groupsOpen && <ProjectGroupsDialog initialGroup={groupToEdit} groups={groups} projects={projects} onReload={reload} onClose={() => {
      setGroupsOpen(false)
      if (groupToEdit) window.requestAnimationFrame(() => groupOriginRef.current?.focus())
    }} />}
  </section>
}
