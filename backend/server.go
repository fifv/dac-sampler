package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type API struct {
	manager    *Manager
	configPath string
	frontend   string
	configMu   sync.Mutex
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func apiError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
func (a *API) Handler() http.Handler {
	mux := http.NewServeMux()
	control := newControlHub()
	mux.HandleFunc("GET /ws/control", control.serve)
	library := &measurementLibrary{path: filepath.Join(filepath.Dir(a.configPath), "measurements.json")}
	mux.HandleFunc("GET /api/measurements", library.serve)
	mux.HandleFunc("POST /api/measurements/import", library.serve)
	mux.HandleFunc("PUT /api/measurements/{id}", library.serve)
	mux.HandleFunc("DELETE /api/measurements/{id}", library.serve)
	mux.HandleFunc("GET /api/ports", func(w http.ResponseWriter, r *http.Request) {
		ports, err := a.manager.driver.Ports()
		if err != nil {
			apiError(w, 503, err.Error())
			return
		}
		if ports == nil {
			ports = []PortInfo{}
		}
		writeJSON(w, 200, map[string]any{"ports": ports})
	})
	mux.HandleFunc("GET /api/config", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, a.manager.Config()) })
	mux.HandleFunc("PUT /api/config", a.putConfig)
	mux.HandleFunc("GET /api/status", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, a.manager.Status()) })
	mux.HandleFunc("GET /ws", a.webSocket)
	mux.HandleFunc("GET /api/loopback/devices", a.loopbackDevices)
	mux.HandleFunc("GET /ws/loopback", a.loopbackSocket)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) { apiError(w, 404, "Unknown API endpoint") })
	mux.Handle("/", a.staticHandler())
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// Trusted-LAN workbench: HTTP and WebSocket clients may use any origin.
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if r.Method == http.MethodOptions && strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Add("Vary", "Access-Control-Request-Method")
			w.Header().Add("Vary", "Access-Control-Request-Headers")
			method := r.Header.Get("Access-Control-Request-Method")
			libraryWrite := strings.HasPrefix(r.URL.Path, "/api/measurements/") && (method == "PUT" || method == "DELETE" || method == "POST")
			if method != http.MethodGet && !(method == http.MethodPut && r.URL.Path == "/api/config") && !libraryWrite {
				apiError(w, http.StatusMethodNotAllowed, "Unsupported preflight method")
				return
			}
			for _, header := range strings.Split(r.Header.Get("Access-Control-Request-Headers"), ",") {
				if header = strings.TrimSpace(header); header != "" && !strings.EqualFold(header, "Content-Type") {
					apiError(w, http.StatusForbidden, "Unsupported preflight header")
					return
				}
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		mux.ServeHTTP(w, r)
	})
}
func (a *API) putConfig(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	var raw map[string]json.RawMessage
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&raw); err != nil {
		apiError(w, 400, "Invalid configuration JSON")
		return
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		apiError(w, 400, "Expected one configuration object")
		return
	}
	fields := []string{"autoConnect", "port", "vid", "pid", "serialNumber", "baudRate"}
	if len(raw) != len(fields) {
		apiError(w, 400, "Send the complete configuration with exactly six fields")
		return
	}
	for _, key := range fields {
		value, ok := raw[key]
		if !ok || string(value) == "null" {
			apiError(w, 400, "Missing configuration field: "+key)
			return
		}
	}
	encoded, _ := json.Marshal(raw)
	var c Config
	if err := json.Unmarshal(encoded, &c); err != nil {
		apiError(w, 400, "Invalid configuration field type")
		return
	}
	if err := c.validate(); err != nil {
		apiError(w, 400, err.Error())
		return
	}
	a.configMu.Lock()
	defer a.configMu.Unlock()
	if err := saveConfig(a.configPath, c); err != nil {
		apiError(w, 500, "Could not save connection settings: "+err.Error())
		return
	}
	a.manager.Update(c)
	writeJSON(w, 200, c)
}
func (a *API) webSocket(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1024)
	ctx := conn.CloseRead(r.Context())
	s := a.manager.Subscribe()
	defer a.manager.Unsubscribe(s)
	write := func(kind websocket.MessageType, data []byte) error {
		writeCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		return conn.Write(writeCtx, kind, data)
	}
	if errors.Is(forwardStream(ctx, s, write), errSlowConsumer) {
		_ = conn.Close(websocket.StatusTryAgainLater, "Stream client could not keep up; reconnect to resume")
	}
}
func (a *API) staticHandler() http.Handler {
	files := http.FileServer(http.Dir(a.frontend))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.WriteHeader(405)
			return
		}
		name := filepath.Join(a.frontend, filepath.FromSlash(strings.TrimPrefix(r.URL.Path, "/")))
		if info, err := os.Stat(name); err == nil && !info.IsDir() {
			files.ServeHTTP(w, r)
			return
		} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
			http.Error(w, "Cannot read frontend", 500)
			return
		}
		if filepath.Ext(r.URL.Path) != "" {
			http.NotFound(w, r)
			return
		}
		index := filepath.Join(a.frontend, "index.html")
		if _, err := os.Stat(index); err != nil {
			http.Error(w, "Frontend is not built. Run npm install && npm run build in frontend/, or use the Vite dev server.", 503)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, index)
	})
}
