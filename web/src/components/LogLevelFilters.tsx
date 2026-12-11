import { useI18n } from '../i18n'
import { LOG_LEVELS, type LogLevel } from '../lib/logTone'
import './LogLevelFilters.css'

export function LogLevelFilters({ hiddenLevels, onToggle }: {
  hiddenLevels: ReadonlySet<LogLevel>
  onToggle: (level: LogLevel) => void
}) {
  const { t } = useI18n()
  const label = t('builds.logLevels.label')

  return <div className="log-level-filters" role="group" aria-label={label}>
    <span aria-hidden="true">{label}</span>
    {LOG_LEVELS.map(level => <button
      key={level}
      type="button"
      aria-pressed={!hiddenLevels.has(level)}
      onClick={() => onToggle(level)}
    >{t(`builds.logLevels.${level}`)}</button>)}
  </div>
}
