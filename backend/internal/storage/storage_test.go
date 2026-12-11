package storage

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestLocalStorageRoundTripAndTraversalGuard(t *testing.T) {
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	content := []byte("synthetic pdf bytes")
	if err := store.Put(ctx, "staging/u1/f1.pdf", bytes.NewReader(content), int64(len(content)), "application/pdf"); err != nil {
		t.Fatal(err)
	}
	rc, err := store.Get(ctx, "staging/u1/f1.pdf")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	_ = rc.Close()
	if !bytes.Equal(got, content) {
		t.Fatalf("content mismatch: got %q", got)
	}
	if err := store.Delete(ctx, "staging/u1/f1.pdf"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get(ctx, "staging/u1/f1.pdf"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
	for _, bad := range []string{"../escape.txt", "/etc/passwd", ""} {
		if err := store.Put(ctx, bad, strings.NewReader("x"), 1, "text/plain"); err == nil {
			t.Errorf("expected error for invalid key %q", bad)
		}
	}
}

func TestOBSStorageSigV4AndRoundTrip(t *testing.T) {
	var mu sync.Mutex
	objects := map[string][]byte{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=ak-test/") {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.Header.Get("X-Amz-Date") == "" || r.Header.Get("X-Amz-Content-Sha256") == "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			objects[r.URL.Path] = body
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			data, ok := objects[r.URL.Path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		case http.MethodDelete:
			delete(objects, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer server.Close()

	store, err := NewOBSStorage(OBSConfig{
		Endpoint:  server.URL,
		Bucket:    "sentinel-bucket",
		Region:    "ap-southeast-4",
		AccessKey: "ak-test",
		SecretKey: "sk-test",
		Client:    server.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	data := []byte("synthetic obs payload")
	if err := store.Put(ctx, "staging/u1/doc.pdf", bytes.NewReader(data), int64(len(data)), "application/pdf"); err != nil {
		t.Fatal(err)
	}
	rc, err := store.Get(ctx, "staging/u1/doc.pdf")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	_ = rc.Close()
	if !bytes.Equal(got, data) {
		t.Fatalf("OBS round-trip mismatch: got %q", got)
	}
	if err := store.Delete(ctx, "staging/u1/doc.pdf"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get(ctx, "staging/u1/doc.pdf"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}
