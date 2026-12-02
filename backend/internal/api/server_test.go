package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"
)

func request(t *testing.T, handler http.Handler, method, path string, input any) (int, []byte) {
	t.Helper()
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(data)
	}
	r := httptest.NewRequest(method, path, body)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w.Code, w.Body.Bytes()
}
func testDB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set TEST_DATABASE_URL to run PostgreSQL integration tests.")
	}
	db, err := OpenDatabase(dsn)
	if err != nil {
		t.Fatal(err)
	}
	pool, _ := db.DB()
	t.Cleanup(func() { _ = pool.Close() })
	if err = Migrate(db); err != nil {
		t.Fatal(err)
	}
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() { tx.Rollback() })
	return tx
}
func TestValidationBeforeDependencies(t *testing.T) {
	handler := NewServer(nil, nil, "").Handler()
	tests := []struct {
		path string
		body string
	}{
		{"/api/claims", `{"title":"   ","documents":[]}`},
		{"/api/claims", `{"title":"ok","documents":[{"filename":"a","unsupported":1}]}`},
		{"/api/claims", `{"title":"ok","documents":[]} {}`},
		{"/api/chat", `{"question":"a"}`},
		{"/api/claims/missing/reviews", `{"decision":"reviewed","note":"  "}`},
		{"/api/claims/missing/reviews", `{"decision":"rejected","note":"Example"}`},
	}
	for _, test := range tests {
		r := httptest.NewRequest("POST", test.path, strings.NewReader(test.body))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 422 {
			t.Errorf("%s: %d %s", test.path, w.Code, w.Body)
		}
	}
}
func TestPostgresClaimLifecycleAndWorkerFailure(t *testing.T) {
	db := testDB(t)
	failed := false
	seenHistory := false
	seenDefaults := false
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failed {
			fail(w, 502, "Synthetic provider failure.")
			return
		}
		var payload struct {
			Claim   ClaimRequest     `json:"claim"`
			History []HistoryEntry   `json:"history"`
			Chunks  []ReferenceChunk `json:"chunks"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			fail(w, 422, "Invalid payload")
			return
		}
		seenHistory = len(payload.History) > 0
		seenDefaults = payload.Claim.Documents[0].Currency == "IDR" && payload.Claim.Documents[0].DocumentType == "other" && payload.Claim.Documents[0].ItemAmounts != nil
		send(w, 200, Report{Documents: payload.Claim.Documents, Findings: []Finding{}, Warnings: []string{}, References: payload.Chunks, RiskScore: 0, Priority: "low", AIStatus: "completed", AnalysisMode: "ai", Disclaimer: "Heuristic priority."})
	}))
	defer worker.Close()
	handler := NewServer(db, NewWorker(worker.URL), "").Handler()
	input := map[string]any{"title": "Synthetic claim", "documents": []map[string]string{{"filename": "claim.txt"}}}
	code, raw := request(t, handler, "POST", "/api/claims", input)
	if code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	var claim Claim
	if err := json.Unmarshal(raw, &claim); err != nil {
		t.Fatal(err)
	}
	if !seenDefaults || len(claim.ID) != 32 || claim.CreatedAt.IsZero() {
		t.Fatalf("Missing defaults/identity: %+v", claim)
	}
	code, raw = request(t, handler, "GET", "/api/claims/"+claim.ID, nil)
	if code != 200 {
		t.Fatalf("read: %d %s", code, raw)
	}
	var persisted Claim
	_ = json.Unmarshal(raw, &persisted)
	if persisted.Documents[0].Currency != "IDR" || persisted.Findings == nil {
		t.Fatal("JSONB fields did not round-trip")
	}
	code, raw = request(t, handler, "POST", "/api/claims/"+claim.ID+"/reviews", map[string]string{"decision": "reviewed", "note": "Synthetic reviewer outcome."})
	if code != 201 {
		t.Fatalf("review: %d %s", code, raw)
	}
	// A new server instance reads the same PostgreSQL state, including the review relation.
	reopened := NewServer(db, NewWorker(worker.URL), "").Handler()
	_, raw = request(t, reopened, "GET", "/api/claims/"+claim.ID, nil)
	_ = json.Unmarshal(raw, &persisted)
	if len(persisted.Reviews) != 1 || persisted.Reviews[0].Note != "Synthetic reviewer outcome." {
		t.Fatalf("Review not persisted: %s", raw)
	}
	code, raw = request(t, handler, "POST", "/api/claims", input)
	if code != 201 || !seenHistory {
		t.Fatalf("History not forwarded: %d %s", code, raw)
	}
	var before, after int64
	db.Model(&Claim{}).Count(&before)
	failed = true
	code, _ = request(t, handler, "POST", "/api/claims", input)
	db.Model(&Claim{}).Count(&after)
	if code != 502 || before != after {
		t.Fatal("Provider failure must not persist a claim")
	}
	code, _ = request(t, handler, "GET", "/api/claims/missing", nil)
	if code != 404 {
		t.Fatal("Missing claim must return 404")
	}
	code, _ = request(t, handler, "POST", "/api/chat", map[string]string{"question": "Which sources?", "claim_id": "missing"})
	if code != 404 {
		t.Fatal("Missing chat context must return 404")
	}
	// PostgreSQL enforces the foreign key, independently of HTTP validation.
	err := db.Transaction(func(tx *gorm.DB) error {
		return tx.Create(&Review{ClaimID: "missing", Decision: "reviewed", Note: "Synthetic"}).Error
	})
	var constraint *pgconn.PgError
	if !errors.As(err, &constraint) || constraint.Code != "23503" {
		t.Fatalf("Expected a PostgreSQL foreign key violation, received %v", err)
	}
}
func TestPostgresKnowledgeDeduplicatesAndSurvivesWorkerOutage(t *testing.T) {
	db := testDB(t)
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/health" {
			send(w, 200, WorkerHealth{Status: "ok", DemoMode: true})
			return
		}
		send(w, 200, map[string]any{"chunks": []ReferenceChunk{{ID: "synthetic-ref", Filename: "guide.md", Page: 1, Text: "Synthetic reference"}}})
	}))
	handler := NewServer(db, NewWorker(worker.URL), "").Handler()
	for range 2 {
		r := httptest.NewRequest("POST", "/api/knowledge", strings.NewReader("placeholder"))
		r.Header.Set("Content-Type", "multipart/form-data; boundary=test")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	code, raw := request(t, handler, "GET", "/api/knowledge", nil)
	if code != 200 || !bytes.Contains(raw, []byte(`"chunks":1`)) {
		t.Fatalf("Deduplication failed: %s", raw)
	}
	worker.Close()
	code, raw = request(t, handler, "GET", "/api/health", nil)
	if code != 200 || !bytes.Contains(raw, []byte(`"status":"degraded"`)) {
		t.Fatalf("Outage status: %d %s", code, raw)
	}
}
func TestDatasetRoutesAreReadOnly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cases.json")
	handler := NewServer(nil, nil, path).Handler()
	code, _ := request(t, handler, "GET", "/api/datasets/synthea", nil)
	if code != 404 {
		t.Fatal("Unprepared dataset must return 404")
	}
	raw := `{"manifest":{"counts":{"prepared_cases":1}},"cases":[{"id":"synthetic","title":"Synthetic","documents":[{"filename":"a.txt","currency":"USD"}],"benchmark":{"variant":"baseline"}}]}`
	if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	code, data := request(t, handler, "GET", "/api/datasets/synthea", nil)
	if code != 200 || bytes.Contains(data, []byte(`"documents"`)) {
		t.Fatalf("Index must return summaries: %s", data)
	}
	code, data = request(t, handler, "GET", "/api/datasets/synthea/synthetic", nil)
	if code != 200 || !bytes.Contains(data, []byte(`"currency":"USD"`)) {
		t.Fatalf("Currency lost: %s", data)
	}
	code, _ = request(t, handler, "GET", "/api/datasets/synthea/missing", nil)
	if code != 404 {
		t.Fatal("Unknown case must return 404")
	}
	code, data = request(t, handler, "GET", "/api/datasets/prepared", nil)
	if code != 200 || bytes.Contains(data, []byte(`"documents"`)) {
		t.Fatalf("Prepared dataset index must return summaries: %d %s", code, data)
	}
	code, data = request(t, handler, "GET", "/api/datasets/prepared/synthetic", nil)
	if code != 200 || !bytes.Contains(data, []byte(`"currency":"USD"`)) {
		t.Fatalf("Prepared dataset must preserve USD: %d %s", code, data)
	}
}

func TestIncompleteWorkerReportIsNotPersisted(t *testing.T) {
	db := testDB(t)
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, map[string]any{"documents": []Document{{Filename: "synthetic.txt"}}, "priority": "low", "risk_score": 0, "disclaimer": "Synthetic incomplete report."})
	}))
	defer worker.Close()
	var before, after int64
	if err := db.Model(&Claim{}).Count(&before).Error; err != nil {
		t.Fatal(err)
	}
	handler := NewServer(db, NewWorker(worker.URL), "").Handler()
	code, raw := request(t, handler, "POST", "/api/claims", map[string]any{"title": "Synthetic claim", "documents": []map[string]string{{"filename": "synthetic.txt"}}})
	if code != 502 {
		t.Fatalf("Expected HTTP 502 for incomplete report, got %d %s", code, raw)
	}
	if err := db.Model(&Claim{}).Count(&after).Error; err != nil {
		t.Fatal(err)
	}
	if after != before {
		t.Fatal("Incomplete report was saved as an analyzed claim")
	}
}
