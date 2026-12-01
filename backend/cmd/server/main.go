package main

import (
	"context"
	"github.com/joho/godotenv"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sentinel/backend/internal/api"
	"syscall"
	"time"
)

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}
func main() {
	_ = godotenv.Load("../.env", ".env")
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		log.Fatal("DATABASE_URL must point to a PostgreSQL database.")
	}
	db, err := api.OpenDatabase(dsn)
	if err != nil {
		log.Fatal("Cannot connect to PostgreSQL. Check DATABASE_URL and database availability.")
	}
	sqlDB, _ := db.DB()
	defer sqlDB.Close()
	if err = api.Migrate(db); err != nil {
		log.Fatal("Cannot migrate PostgreSQL schema: ", err)
	}
	dataset := env("DATASET_PATH", filepath.Join("..", "data", "synthea", "cases.json"))
	handler := api.NewServer(db, api.NewWorker(env("AI_SERVICE_URL", "http://127.0.0.1:8001")), dataset).Handler()
	server := &http.Server{Addr: env("HTTP_ADDR", "127.0.0.1:8080"), Handler: handler, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 5 * time.Minute, WriteTimeout: 6 * time.Minute, IdleTimeout: 60 * time.Second}
	stopped := make(chan os.Signal, 1)
	signal.Notify(stopped, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-stopped
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = server.Shutdown(ctx)
	}()
	log.Printf("Sentinel Go API listening on http://%s", server.Addr)
	if err = server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
