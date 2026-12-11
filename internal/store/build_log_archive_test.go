package store

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestBuildLogHistoryCursorSurvivesAppendAndLegacyUpgrade(t *testing.T) {
	data, build := newBuildLogTestStore(t)
	ctx := context.Background()
	legacy := "第一行\nlegacy second\nlegacy third\n"
	if _, err := data.DB().Exec("UPDATE builds SET log = ? WHERE id = ?", legacy, build.ID); err != nil {
		t.Fatal(err)
	}
	newest, err := data.GetBuildLogPage(ctx, build.ID, 0, 1, 80)
	if err != nil || newest.Log != "legacy third\n" || !newest.HasOlder {
		t.Fatalf("initial page = %+v, err = %v", newest, err)
	}
	if err := data.AppendBuildLog(build.ID, "after restart\n"); err != nil {
		t.Fatal(err)
	}
	older, err := data.GetBuildLogPage(ctx, build.ID, newest.Before, 10, 80)
	if err != nil || older.Log != "第一行\nlegacy second\n" || older.HasOlder {
		t.Fatalf("older page after append = %+v, err = %v", older, err)
	}
	head, err := data.GetBuildLogPage(ctx, build.ID, 0, 2, 80)
	if err != nil || head.Log != "legacy third\nafter restart\n" {
		t.Fatalf("new head = %+v, err = %v", head, err)
	}
}

func TestBuildLogHistoryPagesOneHundredThousandLinesBeyondLegacyTail(t *testing.T) {
	data, build := newBuildLogTestStore(t)
	const total = 100_000
	const suffix = " |INFO| 归档日志，用来验证高容量日志分页和 UTF-8 边界。\n"
	var original strings.Builder
	for line := 1; line <= total; line++ {
		fmt.Fprintf(&original, "%06d%s", line, suffix)
	}
	if err := data.SetBuildLog(build.ID, original.String()); err != nil {
		t.Fatal(err)
	}
	legacy, err := data.GetBuild(build.ID)
	if err != nil || !IsBuildLogTruncated(legacy.Log) {
		t.Fatalf("expected preserved bounded legacy API: %v", err)
	}

	ctx := context.Background()
	var cursor int64
	var pages []string
	for {
		page, err := data.GetBuildLogPage(ctx, build.ID, cursor, BuildLogViewMaxLines, BuildLogViewMaxCharacters)
		if err != nil {
			t.Fatal(err)
		}
		if page.Truncated || len(page.Log) > BuildLogViewMaxCharacters || strings.Count(page.Log, "\n") > BuildLogViewMaxLines || !utf8.ValidString(page.Log) {
			t.Fatalf("invalid page at cursor %d (bytes=%d truncated=%t)", cursor, len(page.Log), page.Truncated)
		}
		pages = append(pages, page.Log)
		if !page.HasOlder {
			break
		}
		if page.Before <= 0 || (cursor > 0 && page.Before >= cursor) {
			t.Fatalf("cursor did not advance backwards: %d -> %d", cursor, page.Before)
		}
		cursor = page.Before
	}
	var restored strings.Builder
	for i := len(pages) - 1; i >= 0; i-- {
		restored.WriteString(pages[i])
	}
	if restored.String() != original.String() {
		t.Fatalf("paged log mismatch: %d of %d lines", strings.Count(restored.String(), "\n"), total)
	}
}

func TestBuildLogHistoryArchiveObeysAgingAndBuildDeletion(t *testing.T) {
	data, build := newBuildLogTestStore(t)
	if err := data.AppendBuildLog(build.ID, "payload\n"); err != nil {
		t.Fatal(err)
	}
	if err := data.FinishBuild(build.ID, "success", 1); err != nil {
		t.Fatal(err)
	}
	if count, err := data.PurgeExpiredBuildLogs(1, time.Now().Add(48*time.Hour)); err != nil || count != 1 {
		t.Fatalf("purge = %d, %v", count, err)
	}
	page, err := data.GetBuildLogPage(context.Background(), build.ID, 0, 50, 800)
	if err != nil || page.Log != BuildLogExpiredMarker {
		t.Fatalf("expired history = %+v, %v", page, err)
	}
	if err := data.AppendBuildLog(build.ID, "another payload\n"); err != nil {
		t.Fatal(err)
	}
	if _, err := data.DB().Exec("DELETE FROM builds WHERE id = ?", build.ID); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := data.DB().QueryRow("SELECT COUNT(*) FROM build_log_chunks WHERE build_id = ?", build.ID).Scan(&left); err != nil || left != 0 {
		t.Fatalf("archive rows left = %d, %v", left, err)
	}
}
