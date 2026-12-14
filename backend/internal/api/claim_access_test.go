package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sentinel/backend/internal/auth"
	"sentinel/backend/internal/storage"
	"strings"
	"testing"
	"time"
)

func TestPostgresClaimObjectAuthorizationAndDeletion(t *testing.T) {
	db := testDB(t)
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var seenHistory []HistoryEntry
	workerCalls := 0
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		workerCalls++
		if r.URL.Path == "/internal/extract" {
			send(w, 200, map[string]any{"documents": []Document{{Filename: "report.pdf", Currency: "USD"}}, "message": "Extracted."})
			return
		}
		var input struct {
			Claim   ClaimRequest   `json:"claim"`
			History []HistoryEntry `json:"history"`
		}
		_ = json.NewDecoder(r.Body).Decode(&input)
		seenHistory = input.History
		send(w, 200, Report{Documents: input.Claim.Documents, Findings: []Finding{}, Warnings: []string{}, References: []ReferenceChunk{}, Priority: "low", AIStatus: "completed", AnalysisMode: "ai", Disclaimer: "Review priority."})
	}))
	defer worker.Close()
	srv := NewServer(db, NewWorker(worker.URL))
	srv.AuthEnabled, srv.Storage = true, store
	handler := srv.Handler()
	actors := map[string]*http.Cookie{}
	for _, name := range []string{"alice", "bob", "admin"} {
		role := auth.RoleVerifier
		if name == "admin" {
			role = auth.RoleAdmin
		}
		if err := srv.Auth.EnsureUser(context.Background(), name, name, role, "test-password-123"); err != nil {
			t.Fatal(err)
		}
		_, token, _, err := srv.Auth.Authenticate(context.Background(), name, "test-password-123")
		if err != nil {
			t.Fatal(err)
		}
		actors[name] = &http.Cookie{Name: auth.SessionCookieName, Value: token}
	}
	call := func(actor, method, path string, input any) *httptest.ResponseRecorder {
		t.Helper()
		body, _ := json.Marshal(input)
		r := httptest.NewRequest(method, path, bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if cookie := actors[actor]; cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	stage := func(actor string) (string, ClaimFile) {
		t.Helper()
		ct, body := buildMultipartUpload(t, map[string][]byte{"report.pdf": []byte("%PDF-1.4 test")})
		r := httptest.NewRequest("POST", "/api/extract", body)
		r.Header.Set("Content-Type", ct)
		r.AddCookie(actors[actor])
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("stage: %d %s", w.Code, w.Body.String())
		}
		var output struct {
			UploadID string      `json:"upload_id"`
			Files    []ClaimFile `json:"files"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &output)
		var stored ClaimFile
		if err := db.First(&stored, "id = ?", output.Files[0].ID).Error; err != nil {
			t.Fatal(err)
		}
		return output.UploadID, stored
	}
	create := func(actor, uploadID string) Claim {
		t.Helper()
		input := map[string]any{"title": actor + " claim", "documents": []Document{{Filename: "report.pdf", Currency: "USD"}}}
		if uploadID != "" {
			input["upload_id"] = uploadID
		}
		w := call(actor, "POST", "/api/claims", input)
		if w.Code != 201 {
			t.Fatalf("create: %d %s", w.Code, w.Body.String())
		}
		var claim Claim
		_ = json.Unmarshal(w.Body.Bytes(), &claim)
		return claim
	}
	uid, file := stage("alice")
	before := workerCalls
	for _, actor := range []string{"bob", "admin"} {
		w := call(actor, "POST", "/api/claims", map[string]any{"title": "stolen upload", "documents": []Document{{Filename: "report.pdf"}}, "upload_id": uid})
		if w.Code != 404 {
			t.Fatalf("%s bound another user's upload: %d %s", actor, w.Code, w.Body.String())
		}
	}
	if workerCalls != before {
		t.Fatal("unauthorized upload reached inference")
	}
	alice := create("alice", uid)
	bob := create("bob", "")
	if len(seenHistory) != 0 {
		t.Fatal("Bob's analysis received Alice's history")
	}
	create("alice", "")
	if len(seenHistory) != 1 || seenHistory[0].ID != alice.ID {
		t.Fatalf("own fallback history was not isolated: %+v", seenHistory)
	}
	participant, date := "MEM-0041", "2026-12-01"
	matching := []Document{{Filename: "report.pdf", ParticipantID: &participant, ServiceDate: &date, Currency: "USD"}}
	for _, id := range []string{alice.ID, bob.ID} {
		if err := db.Create(extractLookupKeys(id, matching)).Error; err != nil {
			t.Fatal(err)
		}
	}
	if w := call("alice", "POST", "/api/claims", map[string]any{"title": "History lookup", "documents": matching}); w.Code != 201 {
		t.Fatalf("history lookup: %d %s", w.Code, w.Body.String())
	}
	if len(seenHistory) != 1 || seenHistory[0].ID != alice.ID {
		t.Fatalf("matched history leaked other accounts: %+v", seenHistory)
	}
	for _, path := range []string{"/api/claims/" + alice.ID, "/api/claims/" + alice.ID + "/files/" + file.ID} {
		if w := call("", "GET", path, nil); w.Code != 401 {
			t.Fatalf("anonymous access: %d", w.Code)
		}
		if w := call("bob", "GET", path, nil); w.Code != 404 {
			t.Fatalf("cross-owner access: %d %s", w.Code, w.Body.String())
		}
		if w := call("admin", "GET", path, nil); w.Code != 200 {
			t.Fatalf("admin access: %d %s", w.Code, w.Body.String())
		}
	}
	w := call("alice", "GET", "/api/claims/"+alice.ID+"/files/"+file.ID, nil)
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), []byte("%PDF-1.4 test")) || w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("authorized PDF: %d %s", w.Code, w.Body.String())
	}
	for _, path := range []string{"/api/claims/" + alice.ID + "/files/report.pdf", "/api/claims/" + bob.ID + "/files/" + file.ID} {
		if w := call("admin", "GET", path, nil); w.Code != 404 {
			t.Fatalf("invalid file binding: %d", w.Code)
		}
	}
	w = call("bob", "GET", "/api/claims?limit=1", nil)
	if w.Code != 200 || w.Header().Get("X-Total-Count") != "1" || bytes.Contains(w.Body.Bytes(), []byte(alice.ID)) {
		t.Fatalf("list leaks claims: %d %s", w.Code, w.Body.String())
	}
	for _, test := range []struct {
		path   string
		input  any
		status int
	}{
		{"/api/claims/" + alice.ID + "/reviews", map[string]string{"decision": "reviewed", "note": "Unauthorized note"}, 404},
		{"/api/chat", map[string]string{"question": "What happened?", "claim_id": alice.ID}, 404},
		{"/api/claims/" + bob.ID + "/reviews", map[string]string{"decision": "acknowledged_resubmission", "note": "Link foreign claim", "related_claim_id": alice.ID}, 422},
		{"/api/claims", map[string]any{"title": "reused", "documents": []Document{{Filename: "report.pdf"}}, "upload_id": uid}, 404},
		{"/api/claims", map[string]any{"title": "spoof", "documents": []Document{{Filename: "report.pdf"}}, "owner_id": "alice"}, 422},
	} {
		if w := call("bob", "POST", test.path, test.input); w.Code != test.status {
			t.Fatalf("%s: %d %s", test.path, w.Code, w.Body.String())
		}
	}
	// Unowned pre-authentication data is not silently assigned to a verifier.
	db.Model(&Claim{}).Where("id = ?", alice.ID).Update("owner_id", nil)
	if w := call("alice", "GET", "/api/claims/"+alice.ID, nil); w.Code != 404 {
		t.Fatal("legacy claim exposed")
	}
	if w := call("admin", "GET", "/api/claims/"+alice.ID, nil); w.Code != 200 {
		t.Fatal("admin cannot access legacy claim")
	}
	if w := call("bob", "DELETE", "/api/claims/"+alice.ID, map[string]string{"confirmation": "DELETE_CLAIM"}); w.Code != 404 {
		t.Fatal("foreign deletion allowed")
	}
	if w := call("bob", "DELETE", "/api/claims", map[string]string{}); w.Code != 422 {
		t.Fatal("bulk deletion did not require confirmation")
	}
	w = call("bob", "DELETE", "/api/claims?search=does-not-match", map[string]string{"confirmation": "DELETE_ALL_CLAIMS"})
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"deleted_claims":1`) {
		t.Fatalf("scoped bulk delete: %d %s", w.Code, w.Body.String())
	}
	if w := call("admin", "GET", "/api/claims/"+alice.ID, nil); w.Code != 200 {
		t.Fatal("bulk delete removed another owner's claim")
	}
	if w := call("admin", "POST", "/api/claims/"+alice.ID+"/reviews", map[string]string{"decision": "reviewed", "note": "Checked before deletion"}); w.Code != 201 {
		t.Fatal("review setup failed")
	}
	w = call("admin", "DELETE", "/api/claims/"+alice.ID, map[string]string{"confirmation": "DELETE_CLAIM"})
	if w.Code != 200 {
		t.Fatalf("delete: %d %s", w.Code, w.Body.String())
	}
	if _, err := store.Get(context.Background(), file.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatal("deleted PDF remains stored")
	}
	if w := call("admin", "GET", "/api/claims/"+alice.ID, nil); w.Code != 404 {
		t.Fatal("deleted claim remains accessible")
	}
	var reviews int64
	db.Model(&Review{}).Where("claim_id = ?", alice.ID).Count(&reviews)
	if reviews != 0 {
		t.Fatal("deleted review remains")
	}
	for i := 0; i < 2; i++ {
		if w := call("admin", "DELETE", "/api/claims", map[string]string{"confirmation": "DELETE_ALL_CLAIMS"}); w.Code != 200 {
			t.Fatalf("admin delete all: %d %s", w.Code, w.Body.String())
		}
	}
}

func TestCrossSiteClaimDeletionIsRejectedBeforeDependencies(t *testing.T) {
	r := httptest.NewRequest("DELETE", "/api/claims", strings.NewReader(`{"confirmation":"DELETE_ALL_CLAIMS"}`))
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	w := httptest.NewRecorder()
	NewServer(nil, nil).Handler().ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatalf("cross-site deletion: %d %s", w.Code, w.Body.String())
	}
}

type failingClaimDeleteStorage struct{ storage.Storage }

func (f failingClaimDeleteStorage) Delete(context.Context, string) error {
	return errors.New("storage temporarily unavailable")
}

func TestPostgresDeletedClaimFileCleanupRetries(t *testing.T) {
	db := testDB(t)
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	srv := NewServer(db, nil)
	srv.Storage = failingClaimDeleteStorage{store}
	c := Claim{ID: "cleanup-claim", Title: "Cleanup", CreatedAt: time.Now(), Report: Report{Documents: []Document{}, Findings: []Finding{}, Warnings: []string{}, References: []ReferenceChunk{}, Priority: "low", AIStatus: "completed", AnalysisMode: "ai", Disclaimer: "Priority."}}
	if err := db.Create(&c).Error; err != nil {
		t.Fatal(err)
	}
	f := ClaimFile{ID: "cleanup-file", ClaimID: &c.ID, UploadID: "old-upload", Filename: "report.pdf", StorageKey: "cleanup/report.pdf", ContentType: "application/pdf", CreatedAt: time.Now()}
	if err := store.Put(context.Background(), f.StorageKey, strings.NewReader("%PDF"), 4, "application/pdf"); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&f).Error; err != nil {
		t.Fatal(err)
	}
	code, body := request(t, srv.Handler(), "DELETE", "/api/claims/"+c.ID, map[string]string{"confirmation": "DELETE_CLAIM"})
	if code != 200 || !bytes.Contains(body, []byte(`"cleanup_failures":1`)) {
		t.Fatalf("cleanup warning: %d %s", code, body)
	}
	var pending ClaimFile
	if err := db.First(&pending, "id = ?", f.ID).Error; err != nil || pending.ClaimID != nil || pending.UploadID != "" {
		t.Fatalf("cleanup metadata not retained safely: %+v %v", pending, err)
	}
	srv.Storage = store
	removed, err := srv.CleanupOrphanUploads(context.Background(), DefaultStagedUploadTTL)
	if err != nil || removed != 1 {
		t.Fatalf("cleanup retry: %d %v", removed, err)
	}
	if _, err := store.Get(context.Background(), f.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatal("cleanup retry left PDF")
	}
}
