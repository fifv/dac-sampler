package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"sync"
	"time"
)

// Mutations are serialized and replace the file atomically. A revision belongs
// to one measurement, so editing one trace never overwrites another device's work.
type measurementLibrary struct {
	mu   sync.Mutex
	path string
}
type libraryRecord map[string]json.RawMessage

var recordID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,160}$`)
var recordColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func recordString(r libraryRecord, key string) string {
	var s string
	_ = json.Unmarshal(r[key], &s)
	return s
}
func recordRevision(r libraryRecord) int               { var n int; _ = json.Unmarshal(r["revision"], &n); return n }
func setRecord(r libraryRecord, key string, value any) { r[key], _ = json.Marshal(value) }
func validateRecord(r libraryRecord) error {
	if !recordID.MatchString(recordString(r, "id")) || len(recordString(r, "name")) > 640 || recordString(r, "name") == "" {
		return errors.New("Invalid measurement identity or name")
	}
	if _, err := time.Parse(time.RFC3339Nano, recordString(r, "savedAt")); err != nil {
		return errors.New("Invalid measurement timestamp")
	}
	var rows []struct {
		Frequency float64  `json:"frequencyHz"`
		Level     *float64 `json:"levelDbFS"`
		Response  *float64 `json:"responseDb"`
	}
	if json.Unmarshal(r["rows"], &rows) != nil || len(rows) == 0 || len(rows) > 10000 {
		return errors.New("Invalid measurement rows")
	}
	for _, row := range rows {
		if row.Frequency <= 0 || row.Frequency > 1000000 || (row.Response != nil && row.Level == nil) {
			return errors.New("Invalid measurement value")
		}
	}
	var start, end float64
	if json.Unmarshal(r["startHz"], &start) != nil || json.Unmarshal(r["endHz"], &end) != nil || start <= 0 || end <= start {
		return errors.New("Invalid frequency range")
	}
	for _, key := range []string{"recorded", "detail", "phase", "color"} {
		var s string
		if json.Unmarshal(r[key], &s) != nil {
			return fmt.Errorf("Invalid %s", key)
		}
	}
	var visible bool
	if json.Unmarshal(r["visible"], &visible) != nil || string(r["visible"]) == "null" || !recordColor.MatchString(recordString(r, "color")) {
		return errors.New("Invalid trace display metadata")
	}
	for _, key := range []string{"progress", "total"} {
		var n int
		if json.Unmarshal(r[key], &n) != nil || string(r[key]) == "null" || n < 0 {
			return errors.New("Invalid measurement progress")
		}
	}
	if revision, ok := r["revision"]; ok {
		var n int
		if json.Unmarshal(revision, &n) != nil || n < 0 {
			return errors.New("Invalid measurement revision")
		}
	}
	return nil
}
func (l *measurementLibrary) read() (map[string]libraryRecord, error) {
	records := map[string]libraryRecord{}
	b, err := os.ReadFile(l.path)
	if errors.Is(err, os.ErrNotExist) {
		return records, nil
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(b, &records); err != nil || records == nil {
		return nil, errors.New("Measurement library could not be read; existing file was not changed")
	}
	return records, nil
}
func (l *measurementLibrary) write(records map[string]libraryRecord) error {
	if err := os.MkdirAll(filepath.Dir(l.path), 0700); err != nil {
		return err
	}
	b, err := json.Marshal(records)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(l.path), ".measurements-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), l.path)
}
func decodeBody(w http.ResponseWriter, r *http.Request, value any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	d := json.NewDecoder(r.Body)
	if err := d.Decode(value); err != nil {
		return err
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return errors.New("Expected one JSON object")
	}
	return nil
}
func (l *measurementLibrary) serve(w http.ResponseWriter, r *http.Request) {
	l.mu.Lock()
	defer l.mu.Unlock()
	records, err := l.read()
	if err != nil {
		apiError(w, 500, err.Error())
		return
	}
	switch r.Method {
	case "GET":
		traces := make([]libraryRecord, 0, len(records))
		for _, trace := range records {
			traces = append(traces, trace)
		}
		writeJSON(w, 200, map[string]any{"traces": traces, "showCurrent": true})
		return
	case "POST":
		var body struct {
			Traces []libraryRecord `json:"traces"`
		}
		if decodeBody(w, r, &body) != nil || len(body.Traces) > 2000 {
			apiError(w, 400, "Invalid import")
			return
		}
		added := 0
		for _, trace := range body.Traces {
			if err := validateRecord(trace); err != nil {
				apiError(w, 400, err.Error())
				return
			}
			// Stable across repeated imports and later renames of the shared copy.
			identity, _ := json.Marshal([]json.RawMessage{trace["id"], trace["savedAt"], trace["rows"]})
			hash := sha256.Sum256(identity)
			id := "import-" + hex.EncodeToString(hash[:])
			if _, ok := records[id]; !ok {
				setRecord(trace, "id", id)
				setRecord(trace, "revision", 1)
				records[id] = trace
				added++
			}
		}
		if err := l.write(records); err != nil {
			apiError(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, map[string]int{"added": added, "existing": len(body.Traces) - added})
		return
	case "PUT":
		var trace libraryRecord
		if decodeBody(w, r, &trace) != nil {
			apiError(w, 400, "Invalid measurement JSON")
			return
		}
		if err := validateRecord(trace); err != nil {
			apiError(w, 400, err.Error())
			return
		}
		id := r.PathValue("id")
		if recordString(trace, "id") != id {
			apiError(w, 400, "Measurement ID mismatch")
			return
		}
		if recordRevision(trace) != recordRevision(records[id]) {
			apiError(w, 409, "Measurement changed on another device. Refresh and retry.")
			return
		}
		setRecord(trace, "revision", recordRevision(trace)+1)
		records[id] = trace
		if err := l.write(records); err != nil {
			apiError(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, trace)
		return
	case "DELETE":
		id := r.PathValue("id")
		revision, _ := strconv.Atoi(r.URL.Query().Get("revision"))
		if current, ok := records[id]; ok && recordRevision(current) != revision {
			apiError(w, 409, "Measurement changed on another device. Refresh and retry.")
			return
		}
		delete(records, id)
		if err := l.write(records); err != nil {
			apiError(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, map[string]bool{"deleted": true})
		return
	}
}
