package store

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	BuildLogArchiveBytes        = 64 << 20
	BuildLogHistoryLinesSetting = "build_log_history_lines"
	DefaultBuildLogHistoryLines = 100_000
	MinBuildLogHistoryLines     = 100
	MaxBuildLogHistoryLines     = 100_000
)

// BuildLogPage is a backwards page of durable output. Before is an absolute
// byte position, so new writes and eviction do not shift an existing cursor.
type BuildLogPage struct {
	Log       string
	Before    int64
	HasOlder  bool
	Truncated bool
}

func addBuildLogArchive(tx *sql.Tx) error {
	if _, err := tx.Exec(`CREATE TABLE IF NOT EXISTS build_log_chunks (
		build_id INTEGER NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
		end_offset INTEGER NOT NULL,
		content BLOB NOT NULL,
		PRIMARY KEY (build_id, end_offset)
	) WITHOUT ROWID`); err != nil {
		return err
	}
	// Historical installs may run SQLite with foreign keys disabled.
	_, err := tx.Exec(`CREATE TRIGGER IF NOT EXISTS delete_build_log_chunks
		AFTER DELETE ON builds BEGIN
			DELETE FROM build_log_chunks WHERE build_id = OLD.id;
		END`)
	return err
}

func appendBuildLogChunk(tx *sql.Tx, id int64, entry string) error {
	if entry == "" {
		return nil
	}
	if _, err := tx.Exec(`INSERT INTO build_log_chunks (build_id, end_offset, content)
		SELECT id, length(CAST(log AS BLOB)), CAST(log AS BLOB)
		FROM builds WHERE id = ? AND length(CAST(log AS BLOB)) > 0
		  AND NOT EXISTS (SELECT 1 FROM build_log_chunks WHERE build_id = ?)`, id, id); err != nil {
		return err
	}
	var end int64
	if err := tx.QueryRow(`INSERT INTO build_log_chunks (build_id, end_offset, content)
		SELECT id, COALESCE((SELECT MAX(end_offset) FROM build_log_chunks WHERE build_id = builds.id), 0) + ?, ?
		FROM builds WHERE id = ? RETURNING end_offset`, len(entry), []byte(entry), id).Scan(&end); err != nil {
		if err == sql.ErrNoRows {
			return nil
		}
		return err
	}
	if end <= BuildLogArchiveBytes {
		return nil
	}
	_, err := tx.Exec(`DELETE FROM build_log_chunks WHERE build_id = ? AND end_offset <= (
		SELECT MIN(end_offset) FROM build_log_chunks WHERE build_id = ? AND end_offset >= ?
	)`, id, id, end-BuildLogArchiveBytes)
	return err
}

func replaceBuildLogChunks(tx *sql.Tx, id int64, log string) error {
	if _, err := tx.Exec("DELETE FROM build_log_chunks WHERE build_id = ?", id); err != nil {
		return err
	}
	log = strings.ToValidUTF8(log, "\uFFFD")
	start := max(0, len(log)-BuildLogArchiveBytes)
	for start < len(log) && !utf8.RuneStart(log[start]) {
		start++
	}
	for start < len(log) {
		end := min(len(log), start+BuildLogAppendMaxBytes)
		for end < len(log) && !utf8.RuneStart(log[end]) {
			end--
		}
		if _, err := tx.Exec(`INSERT INTO build_log_chunks (build_id, end_offset, content)
			SELECT id, ?, ? FROM builds WHERE id = ?`, end, []byte(log[start:end]), id); err != nil {
			return err
		}
		start = end
	}
	return nil
}

type buildLogBounds struct {
	start, end          int64
	archived, truncated bool
}

func readBuildLogBounds(ctx context.Context, tx *sql.Tx, id int64) (buildLogBounds, error) {
	var bounds buildLogBounds
	var archiveEnd sql.NullInt64
	var prefix string
	err := tx.QueryRowContext(ctx, `SELECT
		(SELECT MAX(end_offset) FROM build_log_chunks WHERE build_id = builds.id)
		FROM builds WHERE id = ?`, id).Scan(&archiveEnd)
	if err != nil {
		return bounds, err
	}
	if archiveEnd.Valid {
		bounds.archived = true
		bounds.end = archiveEnd.Int64
		err = tx.QueryRowContext(ctx, `SELECT end_offset-length(content), substr(content, 1, 512)
			FROM build_log_chunks WHERE build_id = ? ORDER BY end_offset LIMIT 1`, id).Scan(&bounds.start, &prefix)
	} else {
		err = tx.QueryRowContext(ctx, `SELECT length(CAST(COALESCE(log,'') AS BLOB)), substr(COALESCE(log,''), 1, 512)
			FROM builds WHERE id = ?`, id).Scan(&bounds.end, &prefix)
	}
	if err != nil {
		return bounds, err
	}
	bounds.truncated = bounds.start > 0 || IsBuildLogTruncated(prefix)
	return bounds, nil
}

func readBuildLogBytes(ctx context.Context, tx *sql.Tx, id int64, archived bool, start, end int64) ([]byte, error) {
	if !archived {
		var log []byte
		err := tx.QueryRowContext(ctx, `SELECT substr(CAST(COALESCE(log,'') AS BLOB), ?, ?) FROM builds WHERE id = ?`,
			start+1, end-start, id).Scan(&log)
		return log, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT substr(content,
			max(?, end_offset-length(content)) - (end_offset-length(content)) + 1,
			min(?, end_offset) - max(?, end_offset-length(content)))
		FROM build_log_chunks
		WHERE build_id = ? AND end_offset > ? AND end_offset <= (
			SELECT end_offset FROM build_log_chunks WHERE build_id = ? AND end_offset >= ? ORDER BY end_offset LIMIT 1
		)
		ORDER BY end_offset`, start, end, start, id, start, id, end)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	log := make([]byte, 0, end-start)
	for rows.Next() {
		var segment []byte
		if err := rows.Scan(&segment); err != nil {
			return nil, err
		}
		log = append(log, segment...)
	}
	return log, rows.Err()
}

// GetBuildLogPage reads at most one page and uses the same read transaction
// for the cursor bounds and byte range.
func (s *Store) GetBuildLogPage(ctx context.Context, id, before int64, maxLines, maxBytes int) (BuildLogPage, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return BuildLogPage{}, err
	}
	defer tx.Rollback()
	bounds, err := readBuildLogBounds(ctx, tx, id)
	if err != nil {
		return BuildLogPage{}, err
	}
	page := BuildLogPage{Truncated: bounds.truncated}
	end := bounds.end
	if before > 0 {
		end = before
	}
	if end <= bounds.start || end > bounds.end {
		return page, nil
	}
	// Fetch one preceding byte to detect whether the byte budget cuts a line.
	start := max(bounds.start, end-int64(maxBytes)-1)
	data, err := readBuildLogBytes(ctx, tx, id, bounds.archived, start, end)
	if err != nil {
		return page, err
	}
	cut := max(0, len(data)-maxBytes)
	if cut > 0 && data[cut-1] != '\n' {
		if boundary := bytes.IndexByte(data[cut:], '\n'); boundary >= 0 && cut+boundary+1 < len(data) {
			cut += boundary + 1
		}
	}
	for cut < len(data) && !utf8.RuneStart(data[cut]) {
		cut++
	}
	text := string(data[cut:])
	lineCut := tailLineStart(text, maxLines)
	page.Log = text[lineCut:]
	page.Before = start + int64(cut+lineCut)
	page.HasOlder = page.Before > bounds.start
	page.Truncated = page.Truncated || IsBuildLogTruncated(page.Log)
	return page, nil
}

// GetRetainedBuildLog is for explicit downloads and searches. Browsing uses
// GetBuildLogPage to avoid loading this complete retained window.
func (s *Store) GetRetainedBuildLog(id int64) (string, bool, error) {
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback()
	bounds, err := readBuildLogBounds(ctx, tx, id)
	if err != nil {
		return "", false, err
	}
	if bounds.start == bounds.end {
		return "", bounds.truncated, nil
	}
	content, err := readBuildLogBytes(ctx, tx, id, bounds.archived, bounds.start, bounds.end)
	if err != nil {
		return "", false, err
	}
	log := string(content)
	if bounds.start > 0 && !strings.HasPrefix(log, BuildLogTruncationMarker) {
		log = BuildLogTruncationMarker + log
	}
	return log, bounds.truncated || IsBuildLogTruncated(log), nil
}

func ParseBuildLogHistoryLines(value string) (int, error) {
	lines, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || lines < MinBuildLogHistoryLines || lines > MaxBuildLogHistoryLines {
		return 0, fmt.Errorf("build_log_history_lines must be between %d and %d", MinBuildLogHistoryLines, MaxBuildLogHistoryLines)
	}
	return lines, nil
}

func (s *Store) GetBuildLogHistoryLines() (int, error) {
	var value string
	err := s.db.QueryRow(`SELECT value FROM env_vars WHERE scope='system' AND project_id IS NULL AND name=?`, BuildLogHistoryLinesSetting).Scan(&value)
	if err != nil && err != sql.ErrNoRows {
		return 0, err
	}
	if lines, err := ParseBuildLogHistoryLines(value); err == nil {
		return lines, nil
	}
	return DefaultBuildLogHistoryLines, nil
}
