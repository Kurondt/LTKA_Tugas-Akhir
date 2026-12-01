package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkerJSONContract(t *testing.T) {
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/analyze" || r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("Unexpected worker request: %s %s %s", r.Method, r.URL.Path, r.Header.Get("Content-Type"))
		}
		var input struct {
			Title string `json:"title"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Title != "Synthetic claim" {
			t.Errorf("Request body was not forwarded: %+v, %v", input, err)
		}
		send(w, 200, map[string]string{"status": "completed"})
	}))
	defer worker.Close()
	var result struct {
		Status string `json:"status"`
	}
	err := NewWorker(worker.URL+"/").JSON(context.Background(), "POST", "/internal/analyze", map[string]string{"title": "Synthetic claim"}, &result)
	if err != nil || result.Status != "completed" {
		t.Fatalf("Result did not round-trip: %+v, %v", result, err)
	}
}

func TestWorkerRejectsUpstreamFailures(t *testing.T) {
	cases := []struct {
		name     string
		status   int
		body     string
		expected int
		detail   string
	}{
		{"validation", 422, `{"detail":"Invalid synthetic document."}`, 422, "Invalid synthetic document."},
		{"provider failure", 502, `{"detail":"Synthetic provider failure."}`, 502, "Synthetic provider failure."},
		{"non-JSON failure", 500, "upstream-secret-must-not-leak", 500, "The AI worker rejected the request."},
		{"malformed success", 200, "not JSON", 502, "The AI worker returned an invalid response."},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(test.status)
				_, _ = w.Write([]byte(test.body))
			}))
			defer worker.Close()
			var result map[string]any
			err := NewWorker(worker.URL).JSON(context.Background(), "GET", "/internal/health", nil, &result)
			var upstream *WorkerError
			if !errors.As(err, &upstream) || upstream.Status != test.expected {
				t.Fatalf("Expected WorkerError HTTP %d, got %v", test.expected, err)
			}
			if upstream.Detail != test.detail {
				t.Fatalf("Expected public detail %q, got %v", test.detail, upstream.Detail)
			}
			encoded, encodeErr := json.Marshal(upstream.Detail)
			if encodeErr != nil {
				t.Fatal(encodeErr)
			}
			if strings.Contains(string(encoded), "upstream-secret-must-not-leak") {
				t.Fatal("Non-JSON upstream body was disclosed")
			}
		})
	}
}

func TestWorkerUnavailable(t *testing.T) {
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	worker.Close()
	var result map[string]any
	err := NewWorker(worker.URL).JSON(context.Background(), "GET", "/internal/health", nil, &result)
	var upstream *WorkerError
	if !errors.As(err, &upstream) || upstream.Status != 503 {
		t.Fatalf("Expected HTTP 503, got %v", err)
	}
}
