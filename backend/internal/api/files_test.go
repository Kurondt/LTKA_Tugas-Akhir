package api

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"sentinel/backend/internal/storage"
	"testing"
)

func buildMultipartUpload(t *testing.T, files map[string][]byte) (string, *bytes.Buffer) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for name, content := range files {
		part, err := mw.CreateFormFile("files", name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	return mw.FormDataContentType(), &buf
}

func TestPostgresStagedUploadBindPreviewAndFailureCleanup(t *testing.T) {
	db := testDB(t)
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	failExtract := false
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/extract" {
			if failExtract {
				fail(w, 502, "Synthetic extraction failure.")
				return
			}
			send(w, 200, map[string]any{
				"documents": []Document{{Filename: "receipt.pdf", DocumentType: "receipt", Currency: "IDR"}},
				"mode":      "api",
				"message":   "Extracted.",
			})
			return
		}
		var payload struct {
			Claim ClaimRequest `json:"claim"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		send(w, 200, Report{
			Documents:    payload.Claim.Documents,
			Findings:     []Finding{},
			Warnings:     []string{},
			References:   []ReferenceChunk{},
			RiskScore:    0,
			Priority:     "low",
			AIStatus:     "completed",
			AnalysisMode: "ai",
			Disclaimer:   "Heuristic priority.",
		})
	}))
	defer worker.Close()

	srv := NewServer(db, NewWorker(worker.URL))
	srv.Storage = store
	handler := srv.Handler()

	// 1. Worker failure during /api/extract must clean up staged DB metadata & objects.
	var beforeCount int64
	db.Model(&ClaimFile{}).Count(&beforeCount)
	failExtract = true
	ct, body := buildMultipartUpload(t, map[string][]byte{"receipt.pdf": []byte("%PDF-1.4 synthetic")})
	req := httptest.NewRequest("POST", "/api/extract", body)
	req.Header.Set("Content-Type", ct)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != 502 {
		t.Fatalf("expected 502 on worker extract failure, got %d %s", rec.Code, rec.Body.String())
	}
	var afterCount int64
	db.Model(&ClaimFile{}).Count(&afterCount)
	if afterCount != beforeCount {
		t.Fatalf("expected staged ClaimFile rows to stay %d after worker failure, got %d", beforeCount, afterCount)
	}

	// 2. Successful /api/extract stages file and returns upload_id + files metadata.
	failExtract = false
	pdfBytes := []byte("%PDF-1.4 synthetic receipt bytes")
	ct, body = buildMultipartUpload(t, map[string][]byte{"receipt.pdf": pdfBytes})
	req = httptest.NewRequest("POST", "/api/extract", body)
	req.Header.Set("Content-Type", ct)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("extract: %d %s", rec.Code, rec.Body.String())
	}
	var extracted struct {
		UploadID string      `json:"upload_id"`
		Files    []ClaimFile `json:"files"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &extracted); err != nil {
		t.Fatal(err)
	}
	if extracted.UploadID == "" || len(extracted.Files) != 1 || extracted.Files[0].Filename != "receipt.pdf" {
		t.Fatalf("unexpected staged metadata: %+v", extracted)
	}

	// 3. Submit claim with upload_id -> binds file to claim.
	code, raw := request(t, handler, "POST", "/api/claims", map[string]any{
		"title":     "Claim with original file",
		"upload_id": extracted.UploadID,
		"documents": []map[string]string{{"filename": "receipt.pdf"}},
	})
	if code != 201 {
		t.Fatalf("create claim: %d %s", code, raw)
	}
	var claim Claim
	_ = json.Unmarshal(raw, &claim)
	if len(claim.Files) != 1 || claim.Files[0].ID != extracted.Files[0].ID {
		t.Fatalf("claim files not bound: %+v", claim.Files)
	}

	// 4. Preview file by opaque ID returns original bytes with inline & nosniff headers.
	for _, ref := range []string{claim.Files[0].ID} {
		r := httptest.NewRequest("GET", "/api/claims/"+claim.ID+"/files/"+ref, nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("preview %s: %d %s", ref, w.Code, w.Body.String())
		}
		if !bytes.Equal(w.Body.Bytes(), pdfBytes) {
			t.Fatalf("preview %s bytes mismatch", ref)
		}
		if w.Header().Get("Content-Type") != "application/pdf" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("unexpected headers: %+v", w.Header())
		}
	}

	code, _ = request(t, handler, "GET", "/api/claims/"+claim.ID+"/files/receipt.pdf", nil)
	if code != 404 {
		t.Fatalf("filename aliases must not resolve: %d", code)
	}

	// 5. Requesting file on another claim returns 404.
	code, _ = request(t, handler, "GET", "/api/claims/missing-claim/files/"+claim.Files[0].ID, nil)
	if code != 404 {
		t.Fatalf("expected 404 for wrong claim, got %d", code)
	}
}
