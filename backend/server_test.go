package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func testAPI(t *testing.T) (*API, *httptest.Server) {
	t.Helper()
	dir := t.TempDir()
	a := &API{manager: newManager(defaultConfig(), &fakeDriver{}), configPath: filepath.Join(dir, "settings.json"), frontend: dir}
	s := httptest.NewServer(a.Handler())
	t.Cleanup(s.Close)
	return a, s
}
func TestConfigRoundTripAndValidation(t *testing.T) {
	a, s := testAPI(t)
	c := defaultConfig()
	c.AutoConnect = false
	c.Port = "COM4"
	c.VID = "abcd"
	b, _ := json.Marshal(c)
	req, _ := http.NewRequest(http.MethodPut, s.URL+"/api/config", bytes.NewReader(b))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatal(resp.Status)
	}
	var returned Config
	if err = json.NewDecoder(resp.Body).Decode(&returned); err != nil {
		t.Fatal(err)
	}
	if returned.VID != "ABCD" || returned.Port != "COM4" || returned.AutoConnect {
		t.Fatalf("bad config %+v", returned)
	}
	persisted, err := loadConfig(a.configPath)
	if err != nil {
		t.Fatal(err)
	}
	if persisted != returned {
		t.Fatalf("persisted %+v != response %+v", persisted, returned)
	}
	for _, body := range []string{`{}`, `{"autoConnect":true}`, string(b) + ` {}`, strings.Replace(string(b), `115200`, `0`, 1)} {
		req, _ := http.NewRequest(http.MethodPut, s.URL+"/api/config", strings.NewReader(body))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 400 {
			t.Fatalf("body %s got %d", body, res.StatusCode)
		}
	}
}
func TestAllOriginsAndEmptyPorts(t *testing.T) {
	_, s := testAPI(t)
	resp, err := http.Get(s.URL + "/api/ports")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if strings.TrimSpace(string(b)) != `{"ports":[]}` {
		t.Fatalf("ports %s", b)
	}
	for _, origin := range []string{"https://example.com", "null", "http://localhost:9999"} {
		req, _ := http.NewRequest(http.MethodGet, s.URL+"/api/status", nil)
		req.Header.Set("Origin", origin)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 200 || res.Header.Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("origin %s: %d", origin, res.StatusCode)
		}
	}
	req, _ := http.NewRequest(http.MethodGet, s.URL+"/api/status", nil)
	req.Host = "192.168.1.20:18787"
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatal("LAN Host rejected")
	}
}

func TestViteCrossOriginRequests(t *testing.T) {
	a, s := testAPI(t)
	for _, origin := range []string{"http://127.0.0.1:5161", "http://localhost:5161", "http://[::1]:5161", "http://192.168.1.20:5161", "https://example.com", "null"} {
		t.Run(origin, func(t *testing.T) {
			request, _ := http.NewRequest(http.MethodOptions, s.URL+"/api/config", nil)
			request.Header.Set("Origin", origin)
			request.Header.Set("Access-Control-Request-Method", "PUT")
			request.Header.Set("Access-Control-Request-Headers", "content-type")
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != 204 || response.Header.Get("Access-Control-Allow-Origin") != "*" || response.Header.Get("Access-Control-Allow-Headers") != "Content-Type" {
				t.Fatalf("preflight: %s %v", response.Status, response.Header)
			}
			config := defaultConfig()
			config.AutoConnect = false
			body, _ := json.Marshal(config)
			request, _ = http.NewRequest(http.MethodPut, s.URL+"/api/config", bytes.NewReader(body))
			request.Header.Set("Origin", origin)
			request.Header.Set("Content-Type", "application/json")
			response, err = http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != 200 || response.Header.Get("Access-Control-Allow-Origin") != "*" || a.manager.Config().AutoConnect {
				t.Fatalf("cross-origin PUT: %s %v", response.Status, response.Header)
			}
		})
	}
	for _, tc := range []struct {
		origin, method, header string
		want                   int
	}{
		{"https://example.com", "PUT", "content-type", 204},
		{"http://127.0.0.1:5161", "DELETE", "content-type", 405},
		{"http://127.0.0.1:5161", "PUT", "x-custom", 403},
	} {
		r := httptest.NewRequest(http.MethodOptions, "http://127.0.0.1:18787/api/config", nil)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("Access-Control-Request-Method", tc.method)
		r.Header.Set("Access-Control-Request-Headers", tc.header)
		w := httptest.NewRecorder()
		a.Handler().ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("%+v: %d", tc, w.Code)
		}
		if w.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatal("missing wildcard CORS permission")
		}
	}
}
func TestWebSocketAllOrigins(t *testing.T) {
	_, s := testAPI(t)
	for _, origin := range []string{"http://localhost:5161", "http://192.168.1.20:5161", "https://example.com", "null"} {
		t.Run(origin, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{origin}}})
			if err != nil {
				t.Fatal(err)
			}
			defer conn.CloseNow()
			if kind, _, err := conn.Read(ctx); err != nil || kind != websocket.MessageText {
				t.Fatalf("missing status: %v", err)
			}
		})
	}
}
func TestWebSocketStatusThenOpaqueBytes(t *testing.T) {
	a, s := testAPI(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{"http://localhost:5177"}}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	kind, b, err := conn.Read(ctx)
	if err != nil || kind != websocket.MessageText {
		t.Fatalf("initial status %v %v", kind, err)
	}
	var status Status
	if json.Unmarshal(b, &status) != nil || status.Type != "status" || status.Clients != 1 {
		t.Fatalf("bad status %s", b)
	}
	a.manager.mu.Lock()
	a.manager.status.State = "connected"
	a.manager.status.SessionID = 7
	a.manager.broadcastLocked([]byte{0, 255, 128, 1})
	a.manager.mu.Unlock()
	kind, b, err = conn.Read(ctx)
	if err != nil || kind != websocket.MessageText {
		t.Fatal("session status must precede binary")
	}
	_ = json.Unmarshal(b, &status)
	if status.SessionID != 7 {
		t.Fatal("wrong session")
	}
	kind, b, err = conn.Read(ctx)
	if err != nil || kind != websocket.MessageBinary || !bytes.Equal(b, []byte{0, 255, 128, 1}) {
		t.Fatalf("binary mismatch %v %v %v", kind, b, err)
	}
}
func TestStaticSPAAndMissingAssets(t *testing.T) {
	a, s := testAPI(t)
	if err := os.WriteFile(filepath.Join(a.frontend, "index.html"), []byte("<title>Sampler</title>"), 0600); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]int{"/": 200, "/analyzer": 200, "/missing.js": 404, "/api/missing": 404} {
		res, err := http.Get(s.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("%s: %d, want %d", path, res.StatusCode, want)
		}
	}
}
func TestConfigWriteFailureDoesNotApply(t *testing.T) {
	a, s := testAPI(t)
	a.configPath = a.frontend // existing directory cannot become a file
	c := defaultConfig()
	c.AutoConnect = false
	b, _ := json.Marshal(c)
	req, _ := http.NewRequest(http.MethodPut, s.URL+"/api/config", bytes.NewReader(b))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 500 {
		t.Fatalf("status %d", res.StatusCode)
	}
	if !a.manager.Config().AutoConnect {
		t.Fatal("failed config was applied")
	}
}
