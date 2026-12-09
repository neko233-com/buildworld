package engine

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/neko233-com/buildworld/internal/store"
)

func TestSelectedRemoteWorkerNeverFallsBack(t *testing.T) {
	db, err := store.New(filepath.Join(t.TempDir(), "workers.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	for _, id := range []string{"first", "second"} {
		if _, err = db.CreateWorker(id, id, "localhost:1234", "unused", []string{"game"}, 1, ""); err != nil {
			t.Fatal(err)
		}
	}
	runner := NewBuildRunner(db, nil, filepath.Join(t.TempDir(), "workspaces"), nil)
	config := &BuildConfig{AgentRequirements: []string{"game"}}
	worker := runner.selectRemoteWorker(config, "second")
	if worker == nil || worker.ID != "second" {
		t.Fatalf("selected worker = %#v", worker)
	}
	if got := runner.selectRemoteWorker(config, "second"); got != nil {
		t.Fatalf("busy worker fell back to %#v", got)
	}
	if got := runner.selectRemoteWorker(config, "missing"); got != nil {
		t.Fatalf("missing worker fell back to %#v", got)
	}
	if got := runner.selectRemoteWorker(&BuildConfig{AgentRequirements: []string{"other"}}, "first"); got != nil {
		t.Fatalf("incompatible worker selected: %#v", got)
	}
}

func TestPipelineFailureAfterQueuedCancellationPreservesState(t *testing.T) {
	db, err := store.New(filepath.Join(t.TempDir(), "cancel.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	project, err := db.CreateProject("cancel-race", "", "", "git", "main", `{}`, 0, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	build, err := db.CreateBuild(project.ID, 1, "manual", "main", "", "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateBuildQueueItem(build.ID, project.ID, project.Name, 0, build.Trigger, build.Branch); err != nil {
		t.Fatal(err)
	}
	if err := db.CancelQueuedBuild(build.ID); err != nil {
		t.Fatal(err)
	}
	runner := NewBuildRunner(db, nil, filepath.Join(t.TempDir(), "workspaces"), nil)
	runner.fail(build.ID, time.Now(), "pipeline fetch interrupted", project)
	got, err := db.GetBuild(build.ID)
	if err != nil || got.Status != "cancelled" || strings.Contains(got.Log, "BUILD FAILED") {
		t.Fatalf("cancelled build was changed: %#v, %v", got, err)
	}
}

func TestWorkerSelectionParameterMustBePublicSafeString(t *testing.T) {
	parameter := BuildParameter{Name: "BUILDWORLD_WORKER_ID", Type: "string"}
	for _, id := range []string{"", "worker-123", "8c9e453f-7592-4106-81fa-318620ed6ea7"} {
		if _, err := ResolveBuildParameters([]BuildParameter{parameter}, map[string]interface{}{parameter.Name: id}); err != nil {
			t.Fatalf("valid ID %q: %v", id, err)
		}
	}
	for _, id := range []string{"../other", " worker", "worker\nother"} {
		if _, err := ResolveBuildParameters([]BuildParameter{parameter}, map[string]interface{}{parameter.Name: id}); err == nil {
			t.Fatalf("invalid ID %q accepted", id)
		}
	}
	parameter.IsSecret = true
	if _, err := ResolveBuildParameters([]BuildParameter{parameter}, nil); err == nil {
		t.Fatal("secret worker ID accepted")
	}
}
