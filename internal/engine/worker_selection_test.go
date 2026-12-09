package engine

import (
	"path/filepath"
	"testing"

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
