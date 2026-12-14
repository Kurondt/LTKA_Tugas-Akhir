package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"sentinel/backend/internal/storage"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Server) removeReferenceObject(key string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := s.Storage.Delete(ctx, key); err != nil {
		slog.Warn("Could not remove a reference storage object", "error", err)
		return err
	}
	return nil
}

func lockKnowledgeCollection(tx *gorm.DB, exclusive bool) error {
	query := "SELECT pg_advisory_xact_lock_shared(hashtextextended('sentinel:knowledge', 0))"
	if exclusive {
		query = "SELECT pg_advisory_xact_lock(hashtextextended('sentinel:knowledge', 0))"
	}
	return tx.Exec(query).Error
}

func (s *Server) deleteAllKnowledge(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Confirmation string `json:"confirmation"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	if input.Confirmation != "DELETE_ALL_REFERENCES" {
		fail(w, 422, "Confirm deletion of all indexed references.")
		return
	}
	files := []ReferenceFile{}
	var deletedFiles, deletedChunks int64
	err := s.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := lockKnowledgeCollection(tx, true); err != nil {
			return err
		}
		if err := tx.Find(&files).Error; err != nil {
			return err
		}
		if err := tx.Model(&ReferenceChunk{}).Distinct("filename").Count(&deletedFiles).Error; err != nil {
			return err
		}
		result := tx.Where("1 = 1").Delete(&ReferenceChunk{})
		if result.Error != nil {
			return result.Error
		}
		deletedChunks = result.RowsAffected
		return tx.Where("1 = 1").Delete(&ReferenceFile{}).Error
	})
	if err != nil {
		fail(w, 500, "Could not delete the reference collection.")
		return
	}
	cleanupFailures := 0
	for _, file := range files {
		if s.Storage == nil {
			cleanupFailures++
		} else if err := s.removeReferenceObject(file.StorageKey); err != nil {
			cleanupFailures++
		}
	}
	send(w, 200, map[string]any{"deleted_files": deletedFiles, "deleted_chunks": deletedChunks, "cleanup_failures": cleanupFailures})
}

func (s *Server) indexReferencePDFs(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 101<<20)
	if err := r.ParseMultipartForm(10 << 20); err != nil {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
		fail(w, 422, "Could not read reference upload. Upload 1-10 PDFs, at most 10 MB each.")
		return
	}
	defer r.MultipartForm.RemoveAll()
	files := r.MultipartForm.File["files"]
	if len(files) < 1 || len(files) > maxUploadFiles {
		fail(w, 422, "Upload 1-10 reference PDFs.")
		return
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	originals := map[string][]byte{}
	names := []string{}
	for _, header := range files {
		name := safeFilename(header.Filename)
		if !utf8.ValidString(name) || !strings.HasSuffix(strings.ToLower(name), ".pdf") || header.Size > maxSingleFileBytes {
			fail(w, 422, "Each reference must be a PDF of at most 10 MB with a valid filename.")
			return
		}
		if _, exists := originals[name]; exists {
			fail(w, 422, "Reference filenames must be unique within an upload.")
			return
		}
		file, err := header.Open()
		if err != nil {
			fail(w, 422, "Could not read reference PDF.")
			return
		}
		data, err := io.ReadAll(io.LimitReader(file, maxSingleFileBytes+1))
		_ = file.Close()
		if err != nil || len(data) > maxSingleFileBytes || !bytes.HasPrefix(data, []byte("%PDF-")) {
			fail(w, 422, "Each reference must contain a valid PDF of at most 10 MB.")
			return
		}
		part, err := writer.CreateFormFile("files", name)
		if err != nil {
			fail(w, 422, "Could not prepare reference filename.")
			return
		}
		_, _ = part.Write(data)
		originals[name] = data
		names = append(names, name)
	}
	_ = writer.Close()
	var prepared struct {
		Chunks []ReferenceChunk `json:"chunks"`
	}
	if err := s.Worker.call(r.Context(), "POST", "/internal/knowledge/prepare", writer.FormDataContentType(), &body, &prepared); err != nil {
		workerFailure(w, err)
		return
	}
	counts := map[string]int{}
	for _, chunk := range prepared.Chunks {
		if _, exists := originals[chunk.Filename]; !exists {
			fail(w, 502, "Indexed reference sources did not match the uploaded PDFs.")
			return
		}
		counts[chunk.Filename]++
	}
	for _, name := range names {
		if counts[name] == 0 {
			fail(w, 422, "No reference text was found in one or more PDFs.")
			return
		}
	}
	stored := []ReferenceFile{}
	saved := false
	defer func() {
		if !saved {
			for _, file := range stored {
				s.removeReferenceObject(file.StorageKey)
			}
		}
	}()
	// Lock filenames in a stable order so overlapping uploads cannot mix PDF versions.
	sort.Strings(names)
	oldKeys := []string{}
	var total int64
	err := s.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := lockKnowledgeCollection(tx, false); err != nil {
			return err
		}
		for _, name := range names {
			if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", name).Error; err != nil {
				return err
			}
			var old ReferenceFile
			if err := tx.First(&old, "filename = ?", name).Error; err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			id, err := newHexID()
			if err != nil {
				return err
			}
			data := originals[name]
			digest := sha256.Sum256(data)
			file := ReferenceFile{Filename: name, PublicID: id, StorageKey: "references/" + id + ".pdf", SizeBytes: int64(len(data)), SHA256: hex.EncodeToString(digest[:]), CreatedAt: time.Now().UTC()}
			stored = append(stored, file)
			if err := s.Storage.Put(r.Context(), file.StorageKey, bytes.NewReader(data), file.SizeBytes, "application/pdf"); err != nil {
				return err
			}
			if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&file).Error; err != nil {
				return err
			}
			if err := tx.Where("filename = ?", name).Delete(&ReferenceChunk{}).Error; err != nil {
				return err
			}
			if old.StorageKey != "" {
				oldKeys = append(oldKeys, old.StorageKey)
			}
		}
		if err := tx.CreateInBatches(prepared.Chunks, 100).Error; err != nil {
			return err
		}
		return tx.Model(&ReferenceChunk{}).Count(&total).Error
	})
	if err != nil {
		fail(w, 500, "Could not save reference PDFs and indexed content.")
		return
	}
	saved = true
	for _, key := range oldKeys {
		s.removeReferenceObject(key)
	}
	send(w, 200, map[string]any{"processed_chunks": len(prepared.Chunks), "total_chunks": total})
}

func (s *Server) serveReferenceFile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("file")
	if decoded, err := hex.DecodeString(id); err != nil || len(decoded) != 16 {
		fail(w, 404, "Reference file not found.")
		return
	}
	if s.Storage == nil {
		fail(w, 404, "Original reference PDF is unavailable. Upload the PDF again with storage enabled.")
		return
	}
	var file ReferenceFile
	err := s.DB.WithContext(r.Context()).First(&file, "public_id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		fail(w, 404, "Original reference PDF is unavailable. Upload the PDF again.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not load reference PDF metadata.")
		return
	}
	reader, err := s.Storage.Get(r.Context(), file.StorageKey)
	if errors.Is(err, storage.ErrNotFound) {
		fail(w, 404, "Stored reference PDF was not found. Upload the PDF again.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not read reference PDF.")
		return
	}
	defer reader.Close()
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": file.Filename}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Security-Policy", "frame-ancestors 'self'")
	w.Header().Set("Referrer-Policy", "no-referrer")
	_, _ = io.Copy(w, reader)
}
