package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sentinel/backend/internal/auth"
	"sentinel/backend/internal/storage"
	"strings"
	"testing"
	"time"
)

type failingReferenceStorage struct {
	storage.Storage
	failPut    bool
	failDelete bool
	lastKey    string
}

func (s *failingReferenceStorage) Delete(ctx context.Context, key string) error {
	if s.failDelete {
		return errors.New("reference storage deletion failed")
	}
	return s.Storage.Delete(ctx, key)
}

func (s *failingReferenceStorage) Put(ctx context.Context, key string, reader io.Reader, size int64, contentType string) error {
	s.lastKey = key
	if err := s.Storage.Put(ctx, key, reader, size, contentType); err != nil {
		return err
	}
	if s.failPut {
		return errors.New("reference storage write failed")
	}
	return nil
}

func TestPostgresReferencePDFLifecycle(t *testing.T) {
	db := testDB(t)
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	mode := "ok"
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mode == "failure" {
			fail(w, 502, "Reference processing failed.")
			return
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
			return
		}
		defer r.MultipartForm.RemoveAll()
		chunks := []ReferenceChunk{}
		for _, header := range r.MultipartForm.File["files"] {
			file, _ := header.Open()
			data, _ := io.ReadAll(file)
			_ = file.Close()
			digest := sha256.Sum256(data)
			filename := header.Filename
			if mode == "unknown_source" {
				filename = "unuploaded.pdf"
			}
			if mode != "empty" {
				chunks = append(chunks, ReferenceChunk{ID: hex.EncodeToString(digest[:])[:20], Filename: filename, Page: 1, Text: string(data)})
			}
		}
		send(w, 200, map[string]any{"chunks": chunks})
	}))
	defer worker.Close()
	server := NewServer(db, NewWorker(worker.URL))
	controlledStore := &failingReferenceStorage{Storage: store}
	server.Storage = controlledStore
	handler := server.Handler()
	upload := func(name string, data []byte) *httptest.ResponseRecorder {
		t.Helper()
		ct, body := buildMultipartUpload(t, map[string][]byte{name: data})
		req := httptest.NewRequest("POST", "/api/knowledge", body)
		req.Header.Set("Content-Type", ct)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	read := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		return rec
	}
	for _, input := range []struct{ name, data string }{{"notes.txt", "text"}, {"bad.pdf", "not a PDF"}} {
		if rec := upload(input.name, []byte(input.data)); rec.Code != 422 {
			t.Fatalf("invalid reference accepted: %d %s", rec.Code, rec.Body)
		}
	}
	filename := "reference guide.pdf"
	path := "/api/knowledge/reference%20guide.pdf"
	original := []byte("%PDF-1.4 first policy version")
	if rec := upload(filename, original); rec.Code != 200 {
		t.Fatalf("index: %d %s", rec.Code, rec.Body)
	}
	var document struct {
		File   ReferenceFile    `json:"file"`
		Chunks []ReferenceChunk `json:"chunks"`
	}
	rec := read(path)
	if err := json.Unmarshal(rec.Body.Bytes(), &document); err != nil || document.File.SHA256 == "" || len(document.Chunks) != 1 || strings.Contains(rec.Body.String(), "StorageKey") {
		t.Fatalf("missing PDF metadata or chunks: %s (%v)", rec.Body, err)
	}
	filePath := "/api/knowledge/files/" + document.File.PublicID
	if decoded, err := hex.DecodeString(document.File.PublicID); err != nil || len(decoded) != 16 {
		t.Fatal("reference file ID must be random 128-bit hex")
	}
	if read(path+"/file").Code != 404 {
		t.Fatal("filename PDF routes must not resolve")
	}
	preview := read(filePath)
	if preview.Code != 200 || !bytes.Equal(preview.Body.Bytes(), original) || preview.Header().Get("Content-Type") != "application/pdf" || !strings.HasPrefix(preview.Header().Get("Content-Disposition"), "inline;") || preview.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("original PDF preview: %d %v %s", preview.Code, preview.Header(), preview.Body)
	}
	for _, failureMode := range []string{"failure", "empty", "unknown_source"} {
		mode = failureMode
		rec = upload(filename, []byte("%PDF-1.4 unsuccessful replacement"))
		if rec.Code < 400 || !bytes.Equal(read(filePath).Body.Bytes(), original) {
			t.Fatalf("failed indexing replaced the original PDF: %s %d", mode, rec.Code)
		}
	}
	mode = "ok"
	controlledStore.failPut = true
	if rec = upload(filename, []byte("%PDF-1.4 interrupted storage write")); rec.Code != 500 || !bytes.Equal(read(filePath).Body.Bytes(), original) {
		t.Fatal("storage failure must retain the previous PDF")
	}
	if _, err := store.Get(t.Context(), controlledStore.lastKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("partial storage write was not cleaned up: %v", err)
	}
	controlledStore.failPut = false
	var previous ReferenceFile
	if err := db.First(&previous, "filename = ?", filename).Error; err != nil {
		t.Fatal(err)
	}
	revised := []byte("%PDF-1.4 revised policy version")
	if rec = upload(filename, revised); rec.Code != 200 {
		t.Fatalf("replace: %d %s", rec.Code, rec.Body)
	}
	if _, err := store.Get(t.Context(), previous.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("superseded PDF remains stored: %v", err)
	}
	if read(filePath).Code != 404 {
		t.Fatal("superseded PDF ID remains accessible")
	}
	rec = read(path)
	_ = json.Unmarshal(rec.Body.Bytes(), &document)
	filePath = "/api/knowledge/files/" + document.File.PublicID
	if !bytes.Equal(read(filePath).Body.Bytes(), revised) {
		t.Fatal("PDF viewer did not switch to the revised original")
	}
	rec = read(path)
	_ = json.Unmarshal(rec.Body.Bytes(), &document)
	if len(document.Chunks) != 1 || document.Chunks[0].Text != string(revised) {
		t.Fatalf("old chunks survived PDF replacement: %s", rec.Body)
	}
	server.AuthEnabled = true
	if read(filePath).Code != 401 {
		t.Fatal("original reference PDFs must require authentication when enabled")
	}
	if err := server.Auth.EnsureUser(t.Context(), "reference-reader", "Reference reader", auth.RoleVerifier, "reference-test-password"); err != nil {
		t.Fatal(err)
	}
	_, token, _, err := server.Auth.Authenticate(t.Context(), "reference-reader", "reference-test-password")
	if err != nil {
		t.Fatal(err)
	}
	for _, check := range []struct {
		path   string
		status int
	}{
		{filePath, 200}, {path + "/file", 404},
		{"/api/knowledge/files/" + strings.Repeat("0", 32), 404},
		{"/api/knowledge/files/reference%20guide.pdf", 404},
	} {
		req := httptest.NewRequest("GET", check.path, nil)
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		if response.Code != check.status {
			t.Fatalf("authenticated reference %s: %d %s", check.path, response.Code, response.Body.String())
		}
	}
	server.AuthEnabled = false
	var latest ReferenceFile
	if err := db.First(&latest, "filename = ?", filename).Error; err != nil {
		t.Fatal(err)
	}
	code, _ := request(t, handler, "DELETE", path, nil)
	if code != 200 || read(filePath).Code != 404 || read(path).Code != 404 {
		t.Fatal("deleted reference is still available")
	}
	if _, err := store.Get(t.Context(), latest.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("deleted reference PDF remains stored: %v", err)
	}
	if err := db.Create(&ReferenceChunk{ID: "legacy-ref", Filename: "legacy.pdf", Page: 1, Text: "Existing indexed reference"}).Error; err != nil {
		t.Fatal(err)
	}
	rec = read("/api/knowledge/legacy.pdf")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"file":null`) || read("/api/knowledge/legacy.pdf/file").Code != 404 {
		t.Fatal("legacy reference must retain text without inventing an original PDF")
	}
	server.Storage = nil
	if read("/api/knowledge/legacy.pdf/file").Code != 404 {
		t.Fatal("reference preview must be unavailable without storage")
	}
	server.Storage = controlledStore
	for _, name := range []string{"bulk-a.pdf", "bulk-b.pdf"} {
		if rec := upload(name, []byte("%PDF-1.4 "+name)); rec.Code != 200 {
			t.Fatalf("bulk fixture: %d %s", rec.Code, rec.Body)
		}
	}
	var originals []ReferenceFile
	if err := db.Where("filename IN ?", []string{"bulk-a.pdf", "bulk-b.pdf"}).Find(&originals).Error; err != nil {
		t.Fatal(err)
	}
	claim := Claim{ID: "bulk-preserved-claim", Title: "Saved claim report", Report: Report{
		Documents: []Document{{Filename: "claim.pdf"}}, Findings: []Finding{}, Warnings: []string{},
		References: []ReferenceChunk{{ID: "legacy-ref", Filename: "legacy.pdf", Page: 1, Text: "Snapshot retained in the saved report"}},
		Priority:   "low", AIStatus: "completed", AnalysisMode: "ai", Disclaimer: "Review priority.",
	}}
	if err := db.Create(&claim).Error; err != nil {
		t.Fatal(err)
	}
	confirmation := map[string]string{"confirmation": "DELETE_ALL_REFERENCES"}
	code, raw := request(t, handler, "DELETE", "/api/knowledge", confirmation)
	var result struct {
		DeletedFiles    int `json:"deleted_files"`
		DeletedChunks   int `json:"deleted_chunks"`
		CleanupFailures int `json:"cleanup_failures"`
	}
	if err := json.Unmarshal(raw, &result); err != nil || code != 200 || result.DeletedFiles < 3 || result.DeletedChunks < 3 || result.CleanupFailures != 0 {
		t.Fatalf("delete collection: %d %s (%v)", code, raw, err)
	}
	if rec := read("/api/knowledge"); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "[]" {
		t.Fatalf("references remain after bulk deletion: %s", rec.Body)
	}
	for _, original := range originals {
		if reader, err := store.Get(t.Context(), original.StorageKey); !errors.Is(err, storage.ErrNotFound) {
			if reader != nil {
				_ = reader.Close()
			}
			t.Fatalf("stored PDF remains after bulk deletion: %v", err)
		}
	}
	if rec := read("/api/claims/" + claim.ID); rec.Code != 200 || !strings.Contains(rec.Body.String(), "Snapshot retained in the saved report") {
		t.Fatal("bulk reference deletion changed saved claim reports")
	}
	code, raw = request(t, handler, "DELETE", "/api/knowledge", confirmation)
	_ = json.Unmarshal(raw, &result)
	if code != 200 || result.DeletedFiles != 0 || result.DeletedChunks != 0 {
		t.Fatalf("repeated bulk deletion should be safe: %d %s", code, raw)
	}
	if rec := upload("cleanup-failure.pdf", []byte("%PDF-1.4 cleanup verification")); rec.Code != 200 {
		t.Fatal("could not prepare cleanup failure fixture")
	}
	controlledStore.failDelete = true
	code, raw = request(t, handler, "DELETE", "/api/knowledge", confirmation)
	_ = json.Unmarshal(raw, &result)
	if code != 200 || result.CleanupFailures != 1 || read("/api/knowledge/cleanup-failure.pdf/file").Code != 404 {
		t.Fatalf("storage cleanup failure must be reported separately: %d %s", code, raw)
	}
}

func TestBulkKnowledgeDeletionRequiresConfirmation(t *testing.T) {
	handler := NewServer(nil, nil).Handler()
	for _, payload := range []map[string]string{{}, {"confirmation": "wrong"}} {
		code, _ := request(t, handler, "DELETE", "/api/knowledge", payload)
		if code != 422 {
			t.Fatalf("expected confirmation validation before dependencies, got %d", code)
		}
	}
}

func TestPostgresExistingReferencePDFGetsStableOpaqueID(t *testing.T) {
	db := testDB(t)
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := ReferenceFile{Filename: "existing.pdf", StorageKey: "references/existing.pdf", SizeBytes: 20, SHA256: "original-checksum", CreatedAt: time.Now().UTC()}
	if err := db.Create(&file).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&file).Update("public_id", nil).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Where("version = ?", "004_reference_file_public_ids").Delete(&SchemaMigration{}).Error; err != nil {
		t.Fatal(err)
	}
	pdf := []byte("%PDF-1.4 existing original")
	if err := store.Put(t.Context(), file.StorageKey, bytes.NewReader(pdf), int64(len(pdf)), "application/pdf"); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	var migrated ReferenceFile
	if err := db.First(&migrated, "filename = ?", file.Filename).Error; err != nil {
		t.Fatal(err)
	}
	if id, err := hex.DecodeString(migrated.PublicID); err != nil || len(id) != 16 || migrated.StorageKey != file.StorageKey || migrated.SHA256 != file.SHA256 {
		t.Fatalf("migration changed original metadata or failed to assign an ID: %+v", migrated)
	}
	server := NewServer(db, nil)
	server.Storage = store
	code, body := request(t, server.Handler(), "GET", "/api/knowledge/files/"+migrated.PublicID, nil)
	if code != 200 || !bytes.Equal(body, pdf) {
		t.Fatalf("migrated PDF preview: %d %s", code, body)
	}
	if code, _ := request(t, server.Handler(), "GET", "/api/knowledge/existing.pdf/file", nil); code != 404 {
		t.Fatal("filename PDF URL remains available")
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	var again ReferenceFile
	if err := db.First(&again, "filename = ?", file.Filename).Error; err != nil || again.PublicID != migrated.PublicID {
		t.Fatal("migration changed an existing opaque ID")
	}
}
