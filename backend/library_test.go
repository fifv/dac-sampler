package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSharedLibraryPersistenceImportAndConflicts(t *testing.T) {
	a, s := testAPI(t)
	trace := libraryRecord{}
	_ = json.Unmarshal([]byte(`{"id":"original","name":"DAC","savedAt":"2026-11-16T00:00:00Z","rows":[{"frequencyHz":1000,"levelDbFS":-30,"responseDb":0}],"startHz":20,"endHz":20000,"color":"#7eb9f2","visible":true,"recorded":"DAC","detail":"","phase":"Complete","progress":1,"total":1}`), &trace)
	request := func(method, path string, value any, status int) map[string]json.RawMessage {
		t.Helper()
		b, _ := json.Marshal(value)
		req, _ := http.NewRequest(method, s.URL+path, bytes.NewReader(b))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var result map[string]json.RawMessage
		_ = json.NewDecoder(res.Body).Decode(&result)
		if res.StatusCode != status {
			t.Fatalf("%s %s: %d %s", method, path, res.StatusCode, result)
		}
		return result
	}
	created := request("PUT", "/api/measurements/original", trace, 200)
	request("PUT", "/api/measurements/original", trace, 409)
	second := libraryRecord{}
	for k, v := range trace {
		second[k] = v
	}
	setRecord(second, "id", "other")
	request("PUT", "/api/measurements/other", second, 200)
	setRecord(created, "name", "Renamed")
	request("PUT", "/api/measurements/original", created, 200)
	request("DELETE", "/api/measurements/original?revision=1", nil, 409)
	first := request("POST", "/api/measurements/import", map[string]any{"traces": []libraryRecord{trace}}, 200)
	again := request("POST", "/api/measurements/import", map[string]any{"traces": []libraryRecord{trace}}, 200)
	if string(first["added"]) != "1" || string(again["added"]) != "0" {
		t.Fatal("import not idempotent")
	}
	// A new handler reads the same durable file.
	recorder := httptest.NewRecorder()
	a.Handler().ServeHTTP(recorder, httptest.NewRequest("GET", "/api/measurements", nil))
	var saved struct {
		Traces []libraryRecord `json:"traces"`
	}
	_ = json.Unmarshal(recorder.Body.Bytes(), &saved)
	if len(saved.Traces) != 3 {
		t.Fatalf("persisted records %d", len(saved.Traces))
	}
	request("DELETE", "/api/measurements/original?revision=2", nil, 200)
}
