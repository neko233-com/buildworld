// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api'
import { dialogs } from '../components/AppDialogs'
import { formatDateTime, formatDate } from '../lib/dateTime'
import ProjectDetail from './ProjectDetail'

vi.mock('../api', () => ({
  getToken: () => localStorage.getItem('token'),
  api: {
    getProject: vi.fn(),
    listReleaseTargets: vi.fn(),
    listReleaseRecords: vi.fn(),
    searchBuilds: vi.fn(),
    listProjectGroups: vi.fn(),
    validateProject: vi.fn(),
    triggerBuild: vi.fn(),
    stopBuild: vi.fn(),
    deleteProject: vi.fn(),
    updateProject: vi.fn(),
  },
}))

vi.mock('../authz', () => ({ canEdit: () => true }))
vi.mock('../components/AppDialogs', () => ({ dialogs: { confirm: vi.fn(), notify: vi.fn() } }))
vi.mock('../components/RunBuildDialog', () => ({
  default: ({ project }: any) => <div role="dialog" aria-label="custom-build">{project.name}</div>,
  normalizeBuildParameterDefinitions: (definitions: any[]) => definitions || [],
}))

const project = {
  id: 7,
  name: 'Weather',
  description: 'Weather checks',
  repo_url: 'https://git.example.test/weather.git',
  repo_type: 'git',
  default_branch: 'main',
  group_id: 3,
  enabled: true,
  config: 'jobs:\n  build:\n    steps: []',
}

const builds = [
  { id: 519, project_id: 7, number: 519, status: 'running', branch: 'main', commit_sha: 'abc519', started_at: '2026-07-22T04:04:00Z' },
  { id: 518, project_id: 7, number: 518, status: 'success', branch: 'main', commit_sha: 'abc518', started_at: '2026-07-22T02:25:00Z', duration_ms: 45_000 },
  { id: 514, project_id: 7, number: 514, status: 'failed', branch: 'release', commit_sha: 'abc514', started_at: '2026-07-21T21:49:00Z', duration_ms: 22_000 },
]

function LocationProbe() {
  return <output aria-label="location">{useLocation().pathname}</output>
}

describe('ProjectDetail Jenkins Job status', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.setItem('locale', 'en')
    vi.mocked(api.getProject).mockResolvedValue(project)
    vi.mocked(api.listReleaseTargets).mockResolvedValue([])
    vi.mocked(api.listReleaseRecords).mockResolvedValue([])
    vi.mocked(api.searchBuilds).mockResolvedValue({ version: 1, items: builds, total: builds.length, limit: 100, offset: 0 })
    vi.mocked(api.listProjectGroups).mockResolvedValue([{ id: 3, name: '服务器 Go' }])
    vi.mocked(api.validateProject).mockResolvedValue({ valid: true, format: 'yaml', stages: 1, steps: 1, parameters: [], allow_long_running: false })
    vi.mocked(api.triggerBuild).mockResolvedValue({ id: 520 })
    vi.mocked(api.stopBuild).mockResolvedValue({})
    vi.mocked(api.deleteProject).mockResolvedValue({})
    vi.mocked(api.updateProject).mockImplementation(async (_id, payload) => ({ id: 7, ...payload }))
    vi.mocked(dialogs.confirm).mockResolvedValue(true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    localStorage.clear()
    vi.useRealTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    vi.clearAllMocks()
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false
  })

  async function renderPage() {
    await act(async () => {
      root.render(<MemoryRouter initialEntries={['/projects/7']}><Routes>
        <Route path="/projects/:id" element={<><ProjectDetail /><LocationProbe /></>} />
        <Route path="/" element={<LocationProbe />} />
        <Route path="/projects/:id/configure" element={<LocationProbe />} />
        <Route path="/projects/:id/build" element={<LocationProbe />} />
        <Route path="/builds/:id" element={<LocationProbe />} />
      </Routes></MemoryRouter>)
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  function button(name: string): HTMLButtonElement {
    const match = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.trim() === name || item.getAttribute('aria-label') === name)
    expect(match).toBeDefined()
    return match as HTMLButtonElement
  }

  it('replaces a stalled project request with a retryable error', async () => {
    vi.useFakeTimers()
    vi.mocked(api.getProject).mockReturnValueOnce(new Promise(() => {}))
    await renderPage()
    expect(container.querySelector('.page-state.loading')).not.toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/timed out|超时/)
    await act(async () => { button('Retry').click(); await Promise.resolve(); await Promise.resolve() })
    expect(container.querySelector('.jenkins-job-layout')).not.toBeNull()
  })

  it('does not show the previous project while another project is loading', async () => {
    vi.useFakeTimers()
    vi.mocked(api.getProject).mockImplementation(id => id === 7 ? Promise.resolve(project) : new Promise(() => {}))
    function SwitchProject() {
      const navigate = useNavigate()
      return <button onClick={() => navigate('/projects/8')}>Switch project</button>
    }
    await act(async () => {
      root.render(<MemoryRouter initialEntries={['/projects/7']}><SwitchProject /><Routes><Route path="/projects/:id" element={<ProjectDetail />} /></Routes></MemoryRouter>)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('h1')?.textContent).toBe('Weather')
    await act(async () => { button('Switch project').click(); await Promise.resolve() })
    expect(container.querySelector('h1')).toBeNull()
    expect(container.querySelector('.page-state.loading')).not.toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
  })

  it('matches Jenkins Job navigation, permalinks, and clickable build history', async () => {
    await renderPage()

    expect(container.querySelector('.jenkins-job-layout')).not.toBeNull()
    expect(container.querySelector('a.active[href="/projects/7"]')?.textContent).toContain('Status')
    expect(container.querySelector('a[href="/projects/7/configure"]')?.textContent).toContain('Configure')
    expect(container.querySelector('a[href="/projects/7/configure#jenkins-configure-general"]')?.textContent).not.toContain('Rename')
    expect(button('Rename').tagName).toBe('BUTTON')
    expect(container.querySelector('a[href="/projects/7/configure#jenkins-configure-pipeline"]')?.textContent).toContain('Stages')
    expect(container.querySelector('a[href="/projects/7/changes"]')?.textContent).toContain('Changes')
    expect(container.querySelector('a[href="/builds/519"]')).not.toBeNull()
    expect(container.querySelector('a[href="/builds/518"]')).not.toBeNull()
    expect(container.querySelector('.jenkins-job-related')?.textContent).toContain('Last successful build')
    expect(container.querySelector('.jenkins-job-related')?.textContent).toContain('#518')
    expect(container.querySelector('.jenkins-job-related')?.textContent).toContain('#514')
    expect(container.querySelector('.jenkins-job-related')?.textContent).toContain(formatDateTime(builds[1].started_at))
    expect(container.querySelector('.jenkins-job-build-list')?.textContent).toContain(formatDateTime(builds[0].started_at))

    const filter = container.querySelector<HTMLInputElement>('input[aria-label="Filter builds..."]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(filter, 'release')
    await act(async () => filter.dispatchEvent(new Event('input', { bubbles: true })))
    const filteredBuildList = container.querySelector('.jenkins-job-build-list')
    expect(filteredBuildList?.querySelector('a[href="/builds/514"]')).not.toBeNull()
    expect(filteredBuildList?.querySelector('a[href="/builds/518"]')).toBeNull()
  })

  it('shows the saved HTTP API below the repository and copies its URL', async () => {
    vi.mocked(api.getProject).mockResolvedValue({
      ...project,
      http_trigger_enabled: true,
      http_trigger_url: 'https://build.example.test/api/trigger/projects/7/secret',
    })
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    await renderPage()

    const trigger = container.querySelector('.jenkins-job-http-trigger')!
    expect(trigger.textContent).toContain('HTTP API')
    expect(trigger.textContent).toContain('POST')
    expect(trigger.querySelector<HTMLInputElement>('input')?.value).toBe('https://build.example.test/api/trigger/projects/7/secret')
    await act(async () => button('Copy').click())
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://build.example.test/api/trigger/projects/7/secret')
    expect(dialogs.notify).toHaveBeenCalledWith('HTTP API URL copied.')
  })

  it('groups build history by day and pages 30 loaded builds at a time', async () => {
    const today = new Date()
    today.setHours(12, 0, 0, 0)
    const yesterday = new Date(today)
    yesterday.setDate(today.getDate() - 1)
    const twoDaysAgo = new Date(today)
    twoDaysAgo.setDate(today.getDate() - 2)
    const history = Array.from({ length: 35 }, (_, index) => {
      const day = new Date(index < 4 ? today : index < 32 ? yesterday : twoDaysAgo)
      day.setHours(23 - (index % 20), index % 60)
      return {
        id: 1000 - index,
        project_id: 7,
        number: 100 - index,
        status: index === 0 ? 'running' : 'success',
        branch: 'main',
        commit_sha: `commit-${index}`,
        started_at: day.toISOString(),
        duration_ms: 1_000,
      }
    })
    vi.mocked(api.searchBuilds).mockResolvedValue({ version: 1, items: history, total: history.length, limit: 100, offset: 0 })
    await renderPage()

    const buildList = container.querySelector('.jenkins-job-build-list')!
    expect(buildList.querySelectorAll('.jenkins-job-build')).toHaveLength(30)
    expect(Array.from(buildList.querySelectorAll('.jenkins-job-build-group > h3')).map(item => item.textContent)).toEqual([
      formatDate(today),
      formatDate(yesterday),
    ])
    expect(buildList.querySelector('a[href="/builds/1000"]')).not.toBeNull()
    expect(buildList.querySelector('a[href="/builds/970"]')).toBeNull()

    const newer = button('Newer builds')
    const older = button('Older builds')
    expect(newer.disabled).toBe(true)
    expect(older.disabled).toBe(false)
    await act(async () => older.click())

    expect(buildList.querySelectorAll('.jenkins-job-build')).toHaveLength(5)
    expect(buildList.querySelector('a[href="/builds/1000"]')).toBeNull()
    expect(buildList.querySelector('a[href="/builds/970"]')).not.toBeNull()
    expect(Array.from(buildList.querySelectorAll('.jenkins-job-build-group > h3')).map(item => item.textContent)).toEqual([
      formatDate(yesterday),
      formatDate(twoDaysAgo),
    ])
    expect(newer.disabled).toBe(false)
    expect(older.disabled).toBe(true)
    expect(api.searchBuilds).toHaveBeenCalledTimes(1)

    const filter = container.querySelector<HTMLInputElement>('input[aria-label="Filter builds..."]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(filter, '#99')
    await act(async () => filter.dispatchEvent(new Event('input', { bubbles: true })))
    expect(buildList.querySelectorAll('.jenkins-job-build')).toHaveLength(1)
    expect(buildList.querySelector('a[href="/builds/999"]')).not.toBeNull()

    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(filter, '')
    await act(async () => filter.dispatchEvent(new Event('input', { bubbles: true })))
    expect(buildList.querySelectorAll('.jenkins-job-build')).toHaveLength(30)
    expect(buildList.querySelector('a[href="/builds/1000"]')).not.toBeNull()
    expect(buildList.querySelector('a[href="/builds/970"]')).toBeNull()
  })

  it('builds immediately with the disabled log-attach default', async () => {
    vi.mocked(api.validateProject).mockResolvedValue({ valid: true, format: 'jenkinsfile', stages: 1, steps: 1, parameters: [{ name: 'ATTACH_LIVE_LOG_ONLY', type: 'boolean', default: false }], allow_long_running: false })
    await renderPage()
    await act(async () => button('Build Now').click())
    expect(api.triggerBuild).toHaveBeenCalledWith(7)
    expect(container.querySelector('output[aria-label="location"]')?.textContent).toBe('/builds/520')
  })
  it('routes every parameterized Jenkins job to Build with Parameters', async () => {
    vi.mocked(api.validateProject).mockResolvedValue({ valid: true, format: 'yaml', stages: 1, steps: 1, parameters: [{ name: 'ENV', type: 'choice', default: 'dev' }], allow_long_running: false })
    await renderPage()

    expect(api.validateProject).not.toHaveBeenCalled()
    await act(async () => button('Build Now').click())

    expect(container.querySelector('output[aria-label="location"]')?.textContent).toBe('/projects/7/build')
    expect(api.triggerBuild).not.toHaveBeenCalled()
  })

  it('shows disabled Jenkins jobs and blocks Build Now', async () => {
    vi.mocked(api.getProject).mockResolvedValue({ ...project, enabled: false })
    await renderPage()

    const buildNow = button('Build Now')
    expect(buildNow.disabled).toBe(true)
    expect(buildNow.title).toBe('Disabled')
    expect(container.querySelector('.jenkins-job-heading')?.textContent).toContain('Disabled')
    await act(async () => buildNow.click())
    expect(api.validateProject).not.toHaveBeenCalled()
    expect(api.triggerBuild).not.toHaveBeenCalled()

    await act(async () => button('Enable Project').click())
    expect(dialogs.confirm).not.toHaveBeenCalled()
    expect(api.updateProject).toHaveBeenCalledWith(7, expect.objectContaining({ enabled: true, name: 'Weather' }))
  })

  it('stops active builds and deletes the job with confirmation', async () => {
    await renderPage()

    await act(async () => button('Stop build #519').click())
    expect(dialogs.confirm).toHaveBeenCalledWith(expect.stringContaining('Weather #519'), expect.any(Object))
    expect(api.stopBuild).toHaveBeenCalledWith(519)

    await act(async () => button('Delete Jenkinsfile Pipeline').click())
    expect(dialogs.confirm).toHaveBeenLastCalledWith(expect.stringContaining('Weather'), expect.any(Object))
    expect(api.deleteProject).toHaveBeenCalledWith(7)
    expect(container.querySelector('output[aria-label="location"]')?.textContent).toBe('/')
  })

  it('renames, moves, and toggles the job with complete update payloads', async () => {
    await renderPage()

    await act(async () => button('Rename').click())
    const renameDialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Rename project"]')!
    const nameInput = renameDialog.querySelector<HTMLInputElement>('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(nameInput, 'Weather Nightly')
    await act(async () => nameInput.dispatchEvent(new Event('input', { bubbles: true })))
    await act(async () => renameDialog.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

    expect(api.updateProject).toHaveBeenCalledWith(7, expect.objectContaining({
      name: 'Weather Nightly',
      config: project.config,
      repo_url: project.repo_url,
      group_id: 3,
      enabled: true,
    }))
    expect(document.querySelector('[role="dialog"][aria-label="Rename project"]')).toBeNull()

    await act(async () => button('Move').click())
    const moveDialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Move project"]')!
    const groupSelect = moveDialog.querySelector<HTMLSelectElement>('select')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(groupSelect, '')
    await act(async () => groupSelect.dispatchEvent(new Event('change', { bubbles: true })))
    await act(async () => moveDialog.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(api.updateProject).toHaveBeenLastCalledWith(7, expect.objectContaining({ group_id: null, name: 'Weather Nightly' }))

    vi.mocked(dialogs.confirm).mockResolvedValueOnce(true)
    await act(async () => button('Disable Project').click())
    expect(dialogs.confirm).toHaveBeenLastCalledWith(expect.stringContaining('Weather Nightly'), expect.objectContaining({ action: 'Disable Project' }))
    expect(api.updateProject).toHaveBeenLastCalledWith(7, expect.objectContaining({ enabled: false, name: 'Weather Nightly', group_id: null }))
    expect(button('Enable Project')).toBeDefined()
  })

  it('opens real Jenkinsfile Pipeline Syntax source and routes to the editor', async () => {
    await renderPage()

    await act(async () => button('Jenkinsfile Pipeline Syntax').click())
    const syntaxDialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Jenkinsfile Pipeline Syntax"]')!
    expect(syntaxDialog.querySelector('pre')?.textContent).toContain('jobs:')
    const openEditor = Array.from(syntaxDialog.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent === 'Open Jenkinsfile Pipeline Editor')!
    await act(async () => openEditor.click())
    expect(container.querySelector('output[aria-label="location"]')?.textContent).toBe('/projects/7/configure')
  })

  it('polls active builds only while the page is visible', async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await renderPage()
    expect(api.searchBuilds).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(2_000)
      await Promise.resolve()
    })
    expect(api.searchBuilds).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => {
      vi.advanceTimersByTime(2_000)
      await Promise.resolve()
    })
    expect(api.searchBuilds).toHaveBeenCalledTimes(2)
  })
})
