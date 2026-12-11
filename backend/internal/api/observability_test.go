package api

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLivenessMetricsAndSafeStructuredLogging(t *testing.T) {
	var logBuf bytes.Buffer
	srv := NewServer(nil, NewWorker("http://127.0.0.1:1"), "")
	srv.Logger = slog.New(slog.NewJSONHandler(&logBuf, nil))
	handler := srv.Handler()

	// Liveness works without DB or AI worker and returns X-Request-Id.
	req := httptest.NewRequest("GET", "/api/health/live?secret=must-not-appear", nil)
	req.Header.Set("Cookie", "sentinel_session=super-secret-cookie")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte(`"status":"ok"`)) {
		t.Fatalf("liveness: %d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Request-Id") == "" {
		t.Fatal("missing X-Request-Id header")
	}

	// Structured JSON log must not leak query string or cookies.
	logged := logBuf.String()
	if strings.Contains(logged, "must-not-appear") || strings.Contains(logged, "super-secret-cookie") {
		t.Fatalf("sensitive data leaked in logs: %s", logged)
	}
	var entry map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(logBuf.Bytes()), &entry); err != nil {
		t.Fatalf("log is not valid JSON: %v (%s)", err, logged)
	}
	if entry["path"] != "/api/health/live" || entry["method"] != "GET" {
		t.Fatalf("unexpected log entry: %+v", entry)
	}

	// Metrics endpoint returns request counters.
	code, raw := request(t, handler, "GET", "/api/metrics", nil)
	if code != 200 {
		t.Fatalf("metrics: %d %s", code, raw)
	}
	var metrics map[string]float64
	if err := json.Unmarshal(raw, &metrics); err != nil {
		t.Fatal(err)
	}
	if metrics["http_requests_total"] < 1 {
		t.Fatalf("expected http_requests_total >= 1, got %+v", metrics)
	}
}
