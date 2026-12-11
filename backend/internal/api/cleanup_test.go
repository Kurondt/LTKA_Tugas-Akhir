package api

import (
	"bytes"
	"context"
	"errors"
	"sentinel/backend/internal/storage"
	"testing"
	"time"
)

func TestPostgresCleanupOrphanUploadsPreservesBoundAndFreshFiles(t *testing.T) {
	db := testDB(t)
	if err := db.Exec("DELETE FROM claim_files;").Error; err != nil {
		t.Fatal(err)
	}
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	// Seed a bound claim so we can verify bound files are never deleted.
	claim := Claim{
		ID:        "00112233445566778899aabbccddeeff",
		CreatedAt: time.Now().UTC().Add(-48 * time.Hour),
		Title:     "Bound Claim",
		Report: Report{
			Documents:    []Document{{Filename: "bound.pdf", DocumentType: "receipt", Currency: "IDR"}},
			Findings:     []Finding{},
			Warnings:     []string{},
			References:   []ReferenceChunk{},
			RiskScore:    0,
			Priority:     "low",
			AIStatus:     "completed",
			AnalysisMode: "ai",
			Disclaimer:   "Heuristic priority.",
		},
	}
	if err := db.Create(&claim).Error; err != nil {
		t.Fatal(err)
	}

	oldTime := time.Now().UTC().Add(-48 * time.Hour)
	freshTime := time.Now().UTC().Add(-10 * time.Minute)
	boundID := claim.ID

	files := []ClaimFile{
		{ID: "orphan-old-1", UploadID: "u1", ClaimID: nil, Filename: "old.pdf", StorageKey: "staging/u1/old.pdf", ContentType: "application/pdf", SizeBytes: 4, SHA256: "aaaa", CreatedAt: oldTime},
		{ID: "orphan-fresh-1", UploadID: "u2", ClaimID: nil, Filename: "fresh.pdf", StorageKey: "staging/u2/fresh.pdf", ContentType: "application/pdf", SizeBytes: 4, SHA256: "bbbb", CreatedAt: freshTime},
		{ID: "bound-old-1", UploadID: "u3", ClaimID: &boundID, Filename: "bound.pdf", StorageKey: "staging/u3/bound.pdf", ContentType: "application/pdf", SizeBytes: 4, SHA256: "cccc", CreatedAt: oldTime},
	}
	for _, f := range files {
		if err := store.Put(ctx, f.StorageKey, bytes.NewReader([]byte("test")), 4, f.ContentType); err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&f).Error; err != nil {
			t.Fatal(err)
		}
	}

	srv := NewServer(db, nil, "")
	srv.Storage = store
	removed, err := srv.CleanupOrphanUploads(ctx, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Fatalf("expected 1 orphan removed, got %d", removed)
	}

	// Old orphan must be deleted from storage and DB.
	if _, err := store.Get(ctx, "staging/u1/old.pdf"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("expected old orphan object deleted, got %v", err)
	}
	// Fresh orphan and old bound file must still exist in storage.
	for _, keepKey := range []string{"staging/u2/fresh.pdf", "staging/u3/bound.pdf"} {
		rc, err := store.Get(ctx, keepKey)
		if err != nil {
			t.Fatalf("expected %s to be preserved, got %v", keepKey, err)
		}
		_ = rc.Close()
	}
}
