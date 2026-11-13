package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"time"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
func run() error {
	base, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	addr := flag.String("addr", ":18787", "HTTP listen address (all interfaces by default)")
	frontend := flag.String("frontend-dir", "../frontend/dist", "Built frontend directory")
	configPath := flag.String("config", filepath.Join(base, "dac-sampler", "config.json"), "Persistent connection settings path")
	flag.Parse()
	if _, _, err := net.SplitHostPort(*addr); err != nil {
		return fmt.Errorf("--addr must be a host and port: %w", err)
	}
	c, err := loadConfig(*configPath)
	if err != nil {
		return err
	}
	manager := newManager(c, systemSerial{})
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); manager.Run(ctx) }()
	api := &API{manager: manager, configPath: *configPath, frontend: *frontend}
	server := &http.Server{Addr: *addr, Handler: api.Handler(), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 * 1024}
	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		cancel()
		<-done
		return err
	}
	log.Printf("dac-sampler bridge: http://%s (settings: %s)", listener.Addr(), *configPath)
	go func() {
		<-ctx.Done()
		shutdown, c := context.WithTimeout(context.Background(), 3*time.Second)
		defer c()
		_ = server.Shutdown(shutdown)
	}()
	err = server.Serve(listener)
	cancel()
	<-done
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
