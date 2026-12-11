package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/neko233-com/buildworld/internal/store"
)

func TestProjectLogFormatDefaultsAndUpdates(t *testing.T) {
	data, err := store.New(filepath.Join(t.TempDir(), "project-log-format.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	handler := &handlers{d: Deps{Store: data}}
	payload := map[string]string{
		"name": "application logs", "config": "jobs:\n  build:\n    steps:\n      - run: echo ok",
	}
	body := func() *bytes.Reader {
		encoded, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		return bytes.NewReader(encoded)
	}
	created := httptest.NewRecorder()
	handler.createProject(created, httptest.NewRequest(http.MethodPost, "/api/projects/", body()))
	var project store.Project
	if err := json.Unmarshal(created.Body.Bytes(), &project); err != nil {
		t.Fatal(err)
	}
	if created.Code != http.StatusCreated || project.LogFormat != "text" {
		t.Fatalf("create = %d %s", created.Code, created.Body.String())
	}
	build, err := data.CreateBuild(project.ID, 1, "manual", "main", "", "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}

	update := func(status int, format string) {
		t.Helper()
		response := httptest.NewRecorder()
		handler.updateProject(response, requestWithRouteID(http.MethodPut, "/api/projects/1", body(), project.ID))
		if response.Code != status || (format != "" && !strings.Contains(response.Body.String(), `"log_format":"`+format+`"`)) {
			t.Fatalf("update = %d %s, want status %d and format %q", response.Code, response.Body.String(), status, format)
		}
	}
	payload["log_format"] = "json"
	update(http.StatusOK, "json")
	delete(payload, "log_format")
	update(http.StatusOK, "json")
	payload["log_format"] = "auto"
	update(http.StatusUnprocessableEntity, "")

	response := httptest.NewRecorder()
	handler.getBuild(response, buildLogRequest(build.ID, "?include_log=false"))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"log_format":"json"`) {
		t.Fatalf("build = %d %s", response.Code, response.Body.String())
	}
	payload["log_format"] = "text"
	update(http.StatusOK, "text")
}
