package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/neko233-com/buildworld/internal/engine"
	"github.com/neko233-com/buildworld/internal/store"
)

func TestBuildQueueCapacityUsesStoredBuiltinLimit(t *testing.T) {
	data, err := store.New(filepath.Join(t.TempDir(), "queue-capacity.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	if err := data.SetEnvVar("system", nil, "local_agent_concurrency", "3", false, ""); err != nil {
		t.Fatalf("set builtin concurrency: %v", err)
	}

	handler := &handlers{d: Deps{Store: data}}
	response := httptest.NewRecorder()
	handler.getBuildQueueCapacity(response, httptest.NewRequest(http.MethodGet, "/api/build-queue/capacity", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var payload struct {
		Executor            string `json:"executor"`
		MaxConcurrentBuilds int    `json:"max_concurrent_builds"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode capacity: %v", err)
	}
	if payload.Executor != "builtin" || payload.MaxConcurrentBuilds != 3 {
		t.Fatalf("capacity = %#v, want builtin / 3", payload)
	}
}

func TestCancelQueuedBuildRejectsStartedTask(t *testing.T) {
	data, err := store.New(filepath.Join(t.TempDir(), "cancel-queued.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	project, err := data.CreateProject("cancel-queued", "", "", "git", "main", `{"stages":[]}`, 0, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	queued, err := data.CreateBuild(project.ID, 1, "manual", "main", "", "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	running, err := data.CreateBuild(project.ID, 2, "manual", "main", "", "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := data.StartBuild(running.ID); err != nil {
		t.Fatal(err)
	}
	handler := &handlers{d: Deps{Store: data}}
	for _, tc := range []struct {
		id   int64
		code int
	}{{queued.ID, http.StatusOK}, {running.ID, http.StatusConflict}} {
		response := httptest.NewRecorder()
		handler.cancelQueuedBuild(response, requestWithRouteID(http.MethodPost, "/api/builds/1/cancel-queued", nil, tc.id))
		if response.Code != tc.code {
			t.Fatalf("build %d: status=%d body=%s", tc.id, response.Code, response.Body.String())
		}
	}
}

func TestBuildQueueCapacityReportsEffectiveGlobalAndLocalLimits(t *testing.T) {
	data, err := store.New(filepath.Join(t.TempDir(), "queue-capacity-effective.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	if err := data.SetEnvVar("system", nil, "local_agent_concurrency", "64", false, ""); err != nil {
		t.Fatal(err)
	}
	if err := data.SetEnvVar("system", nil, "build_concurrency", "32", false, ""); err != nil {
		t.Fatal(err)
	}
	handler := &handlers{d: Deps{Store: data}}
	response := httptest.NewRecorder()
	handler.getBuildQueueCapacity(response, httptest.NewRequest(http.MethodGet, "/api/build-queue/capacity", nil))
	var payload struct {
		MaxConcurrentBuilds int `json:"max_concurrent_builds"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if payload.MaxConcurrentBuilds != 32 {
		t.Fatalf("effective capacity=%d, want 32", payload.MaxConcurrentBuilds)
	}
}

func TestReorderBuildQueueUsesVersionedOperation(t *testing.T) {
	data, err := store.New(filepath.Join(t.TempDir(), "queue-api.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	project, err := data.CreateProject("queue-api", "", "", "git", "main", `{"stages":[]}`, 0, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var last *store.BuildQueueItem
	for number := 1; number <= 3; number++ {
		build, err := data.CreateBuild(project.ID, number, "manual", "main", "", "", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		last, err = data.CreateBuildQueueItem(build.ID, project.ID, project.Name, 0, build.Trigger, build.Branch)
		if err != nil {
			t.Fatal(err)
		}
	}
	handler := &handlers{d: Deps{Store: data}}
	response := httptest.NewRecorder()
	handler.reorderBuildQueue(
		response,
		requestWithRouteID(http.MethodPut, "/api/build-queue/3", strings.NewReader(`{"operation":"move_top"}`), last.ID),
	)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var result engine.BuildQueueReorderResult
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if result.Version != engine.BuildQueueReorderVersion || result.Position != 1 || result.Items[0].ID != last.ID {
		t.Fatalf("result = %#v", result)
	}
}

func TestReorderBuildQueueRejectsUnknownOperation(t *testing.T) {
	data, err := store.New(filepath.Join(t.TempDir(), "queue-api.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	handler := &handlers{d: Deps{Store: data}}
	response := httptest.NewRecorder()
	handler.reorderBuildQueue(
		response,
		requestWithRouteID(http.MethodPut, "/api/build-queue/1", strings.NewReader(`{"operation":"teleport"}`), 1),
	)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestReorderBuildQueueRequiresNamedOperation(t *testing.T) {
	data, err := store.New(filepath.Join(t.TempDir(), "queue-api.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	handler := &handlers{d: Deps{Store: data}}

	for _, body := range []string{`{}`, `{"priority":42}`} {
		response := httptest.NewRecorder()
		handler.reorderBuildQueue(
			response,
			requestWithRouteID(http.MethodPut, "/api/build-queue/1", strings.NewReader(body), 1),
		)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "operation is required") {
			t.Fatalf("body %s: status = %d, response = %s", body, response.Code, response.Body.String())
		}
	}
}
