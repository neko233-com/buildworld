import { useI18n } from '../i18n'
import type { useLogHistory } from '../lib/useLogHistory'
import './BuildLogHistory.css'

export function BuildLogHistory({ history, lineCount, onLoad, onLatest }: {
  history: ReturnType<typeof useLogHistory>
  lineCount: number
  onLoad: () => void
  onLatest: () => void
}) {
  const { t } = useI18n()
  if (!history.canLoad && !history.atLimit && history.head === undefined && !history.error) return null

  return <div className="build-log-history">
    {(history.canLoad || history.error) && <button type="button" onClick={onLoad} disabled={history.loading} aria-busy={history.loading}>
      {t(history.loading ? 'common.loading' : history.error ? 'common.retry' : 'builds.loadOlderLogs')}
    </button>}
    <span role="status">{t('builds.loadedLogLines').replace('{loaded}', String(lineCount)).replace('{limit}', String(history.limit))}</span>
    {history.atLimit && <span>{t('builds.logHistoryLimitReached')}</span>}
    {history.head !== undefined && <><button type="button" onClick={onLatest}>{t('builds.backToLatestLogs')}</button><span>{t('builds.browsingLogHistory')}</span></>}
    {history.error && <span role="alert">{history.error}</span>}
  </div>
}
