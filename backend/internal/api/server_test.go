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

func TestClaimsQueryValidationBeforeDB(t *testing.T) {
	handler := NewServer(nil, nil, "").Handler()
	invalidPaths := []string{
		"/api/claims?sort=invalid",
		"/api/claims?priority=critical",
		"/api/claims?review_status=approved",
		"/api/claims?limit=0",
		"/api/claims?limit=101",
		"/api/claims?limit=abc",
		"/api/claims?offset=-1",
		"/api/claims?offset=xyz",
	}
	for _, path := range invalidPaths {
		code, raw := request(t, handler, "GET", path, nil)
		if code != 422 {
			t.Errorf("%s: expected 422, got %d %s", path, code, raw)
		}
	}
	longFilename := "/api/knowledge/" + strings.Repeat("a", 201)
	if code, raw := request(t, handler, "GET", longFilename, nil); code != 422 {
		t.Errorf("long knowledge filename: expected 422, got %d %s", code, raw)
	}
}

func TestPostgresTriageQueueResubmissionAndKnowledgeDelete(t *testing.T) {
	db := testDB(t)
	// Isolate test rows inside the rolled-back transaction so pre-existing dev rows never affect counts.
	if err := db.Exec("DELETE FROM reviews; DELETE FROM claim_files; DELETE FROM claim_lookup_keys; DELETE FROM claims; DELETE FROM reference_chunks;").Error; err != nil {
		t.Fatal(err)
	}
	scores := map[string]struct {
		score    int
		priority string
	}{
		"Low Claim Alpha":    {10, "low"},
		"High Claim Beta":    {85, "high"},
		"Medium Claim Gamma": {45, "medium"},
	}
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/knowledge/prepare" {
			send(w, 200, map[string]any{"chunks": []ReferenceChunk{
				{ID: "ref-a1", Filename: "policy-a.pdf", Page: 1, Text: "Policy A page 1"},
				{ID: "ref-a2", Filename: "policy-a.pdf", Page: 2, Text: "Policy A page 2"},
				{ID: "ref-b1", Filename: "policy-b.pdf", Page: 1, Text: "Policy B page 1"},
			}})
			return
		}
		var payload struct {
			Claim ClaimRequest `json:"claim"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		meta := scores[payload.Claim.Title]
		send(w, 200, Report{
			Documents:    payload.Claim.Documents,
			Findings:     []Finding{},
			Warnings:     []string{},
			References:   []ReferenceChunk{},
			RiskScore:    meta.score,
			Priority:     meta.priority,
			AIStatus:     "completed",
			AnalysisMode: "ai",
			Disclaimer:   "Heuristic priority.",
		})
	}))
	defer worker.Close()

	handler := NewServer(db, NewWorker(worker.URL), "").Handler()

	created := map[string]Claim{}
	for _, title := range []string{"Low Claim Alpha", "High Claim Beta", "Medium Claim Gamma"} {
		code, raw := request(t, handler, "POST", "/api/claims", map[string]any{
			"title":     title,
			"documents": []map[string]string{{"filename": "doc.txt"}},
		})
		if code != 201 {
			t.Fatalf("create %s: %d %s", title, code, raw)
		}
		var c Claim
		_ = json.Unmarshal(raw, &c)
		created[title] = c
	}

	// Add two reviews on High Claim Beta: first needs_review, then acknowledged_resubmission linked to Low Claim Alpha.
	betaID := created["High Claim Beta"].ID
	alphaID := created["Low Claim Alpha"].ID
	code, raw := request(t, handler, "POST", "/api/claims/"+betaID+"/reviews", map[string]any{
		"decision": "needs_review",
		"note":     "Initial triage check.",
	})
	if code != 201 {
		t.Fatalf("first review: %d %s", code, raw)
	}
	// Self-referencing related_claim_id must fail.
	code, _ = request(t, handler, "POST", "/api/claims/"+betaID+"/reviews", map[string]any{
		"decision":         "acknowledged_resubmission",
		"note":             "Self link test.",
		"related_claim_id": betaID,
	})
	if code != 422 {
		t.Fatalf("expected 422 for self-referencing related_claim_id, got %d", code)
	}
	// Missing related_claim_id must fail.
	code, _ = request(t, handler, "POST", "/api/claims/"+betaID+"/reviews", map[string]any{
		"decision":         "acknowledged_resubmission",
		"note":             "Missing link test.",
		"related_claim_id": "nonexistent-claim-id",
	})
	if code != 422 {
		t.Fatalf("expected 422 for missing related_claim_id, got %d", code)
	}
	// Valid acknowledged_resubmission with related_claim_id succeeds.
	code, raw = request(t, handler, "POST", "/api/claims/"+betaID+"/reviews", map[string]any{
		"decision":         "acknowledged_resubmission",
		"note":             "Corrected billing resubmission verified.",
		"related_claim_id": alphaID,
	})
	if code != 201 {
		t.Fatalf("resubmission review: %d %s", code, raw)
	}

	// Sort by priority_desc and verify latest_review + X-Total-Count.
	r := httptest.NewRequest("GET", "/api/claims?sort=priority_desc&limit=2&offset=0", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("list claims: %d %s", w.Code, w.Body.String())
	}
	if got := w.Header().Get("X-Total-Count"); got != "3" {
		t.Fatalf("expected X-Total-Count=3, got %q", got)
	}
	var listed []ClaimSummary
	if err := json.Unmarshal(w.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed) != 2 || listed[0].Title != "High Claim Beta" || listed[1].Title != "Medium Claim Gamma" {
		t.Fatalf("unexpected priority_desc order: %+v", listed)
	}
	if listed[0].LatestReview == nil || listed[0].LatestReview.Decision != "acknowledged_resubmission" {
		t.Fatalf("expected latest_review=acknowledged_resubmission, got %+v", listed[0].LatestReview)
	}
	if listed[0].LatestReview.RelatedClaimID == nil || *listed[0].LatestReview.RelatedClaimID != alphaID {
		t.Fatalf("expected related_claim_id=%s, got %+v", alphaID, listed[0].LatestReview.RelatedClaimID)
	}
	if listed[1].LatestReview != nil {
		t.Fatalf("expected nil latest_review for unreviewed claim, got %+v", listed[1].LatestReview)
	}

	// Filter by review_status=unreviewed and search.
	code, raw = request(t, handler, "GET", "/api/claims?review_status=unreviewed&search=Gamma", nil)
	if code != 200 {
		t.Fatalf("filter unreviewed: %d %s", code, raw)
	}
	_ = json.Unmarshal(raw, &listed)
	if len(listed) != 1 || listed[0].Title != "Medium Claim Gamma" {
		t.Fatalf("unexpected filtered claims: %+v", listed)
	}

	// Filter by priority=high & review_status=acknowledged_resubmission.
	code, raw = request(t, handler, "GET", "/api/claims?priority=high&review_status=acknowledged_resubmission", nil)
	if code != 200 {
		t.Fatalf("filter priority+review_status: %d %s", code, raw)
	}
	_ = json.Unmarshal(raw, &listed)
	if len(listed) != 1 || listed[0].ID != betaID {
		t.Fatalf("unexpected high+resubmission claims: %+v", listed)
	}

	// Knowledge base upload + content inspection + delete.
	uploadReq := httptest.NewRequest("POST", "/api/knowledge", strings.NewReader("placeholder"))
	uploadReq.Header.Set("Content-Type", "multipart/form-data; boundary=test")
	uploadRec := httptest.NewRecorder()
	handler.ServeHTTP(uploadRec, uploadReq)
	if uploadRec.Code != 200 {
		t.Fatalf("upload knowledge: %d %s", uploadRec.Code, uploadRec.Body.String())
	}

	code, raw = request(t, handler, "GET", "/api/knowledge/policy-a.pdf", nil)
	if code != 200 {
		t.Fatalf("get knowledge document: %d %s", code, raw)
	}
	var doc struct {
		Filename string           `json:"filename"`
		Pages    int              `json:"pages"`
		Chunks   []ReferenceChunk `json:"chunks"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Filename != "policy-a.pdf" || doc.Pages != 2 || len(doc.Chunks) != 2 || doc.Chunks[0].Page != 1 || doc.Chunks[1].Page != 2 {
		t.Fatalf("unexpected knowledge document payload: %+v", doc)
	}
	code, _ = request(t, handler, "GET", "/api/knowledge/missing.pdf", nil)
	if code != 404 {
		t.Fatalf("expected 404 getting missing knowledge document, got %d", code)
	}

	code, raw = request(t, handler, "DELETE", "/api/knowledge/policy-a.pdf", nil)
	if code != 200 || !bytes.Contains(raw, []byte(`"deleted_chunks":2`)) || !bytes.Contains(raw, []byte(`"total_chunks":1`)) {
		t.Fatalf("delete knowledge: %d %s", code, raw)
	}
	code, _ = request(t, handler, "DELETE", "/api/knowledge/policy-a.pdf", nil)
	if code != 404 {
		t.Fatalf("expected 404 deleting missing knowledge, got %d", code)
	}
}
