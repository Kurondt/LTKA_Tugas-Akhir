package main

import (
	"context"
	"github.com/joho/godotenv"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sentinel/backend/internal/api"
	"sentinel/backend/internal/auth"
	"sentinel/backend/internal/storage"
	"strings"
	"syscall"
	"time"
)

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}
func envBool(name string) bool {
	v := strings.TrimSpace(strings.ToLower(os.Getenv(name)))
	return v == "true" || v == "1" || v == "yes"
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
	dataset := env("DATASET_PATH", filepath.Join("..", "data", "cms", "cases.json"))
	worker := api.NewWorkerWithToken(env("AI_SERVICE_URL", "http://127.0.0.1:8001"), os.Getenv("INTERNAL_API_TOKEN"))
	srv := api.NewServer(db, worker, dataset)
	srv.Logger = slog.New(slog.NewJSONHandler(os.Stdout, nil))
	srv.AuthEnabled = envBool("AUTH_ENABLED")
	srv.CookieSecure = envBool("COOKIE_SECURE")
	switch strings.ToLower(strings.TrimSpace(os.Getenv("STORAGE_DRIVER"))) {
	case "", "none":
	case "local":
		store, err := storage.NewLocalStorage(env("STORAGE_LOCAL_DIR", filepath.Join("..", "data", "uploads")))
		if err != nil {
			log.Fatal("Cannot initialize local document storage: ", err)
		}
		srv.Storage = store
	case "obs":
		store, err := storage.NewOBSStorage(storage.OBSConfig{
			Endpoint:  os.Getenv("OBS_ENDPOINT"),
			Bucket:    os.Getenv("OBS_BUCKET"),
			Region:    os.Getenv("OBS_REGION"),
			AccessKey: os.Getenv("OBS_ACCESS_KEY"),
			SecretKey: os.Getenv("OBS_SECRET_KEY"),
		})
		if err != nil {
			log.Fatal("Cannot initialize OBS document storage: ", err)
		}
		srv.Storage = store
	default:
		log.Fatal("Unsupported STORAGE_DRIVER. Use none, local, or obs.")
	}
	if u, p := os.Getenv("BOOTSTRAP_ADMIN_USERNAME"), os.Getenv("BOOTSTRAP_ADMIN_PASSWORD"); u != "" && p != "" {
		if err := srv.Auth.EnsureUser(context.Background(), u, env("BOOTSTRAP_ADMIN_NAME", "Administrator"), auth.RoleAdmin, p); err != nil {
			log.Fatal("Cannot bootstrap admin user: ", err)
		}
	}
	if u, p := os.Getenv("BOOTSTRAP_VERIFIER_USERNAME"), os.Getenv("BOOTSTRAP_VERIFIER_PASSWORD"); u != "" && p != "" {
		if err := srv.Auth.EnsureUser(context.Background(), u, env("BOOTSTRAP_VERIFIER_NAME", "Verifier"), auth.RoleVerifier, p); err != nil {
			log.Fatal("Cannot bootstrap verifier user: ", err)
		}
	}
	handler := srv.Handler()
	maintCtx, stopMaint := context.WithCancel(context.Background())
	defer stopMaint()
	srv.StartMaintenance(maintCtx, api.DefaultMaintenanceInterval, api.DefaultStagedUploadTTL)
	server := &http.Server{Addr: env("HTTP_ADDR", "127.0.0.1:8080"), Handler: handler, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 5 * time.Minute, WriteTimeout: 6 * time.Minute, IdleTimeout: 60 * time.Second}
	stopped := make(chan os.Signal, 1)
	signal.Notify(stopped, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-stopped
		stopMaint()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = server.Shutdown(ctx)
	}()
	log.Printf("Sentinel Go API listening on http://%s", server.Addr)
	if err = server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
