package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"path/filepath"
	"sentinel/backend/internal/auth"
	"sentinel/backend/internal/storage"
	"strings"
	"time"

	"gorm.io/gorm"
)

const (
	maxSingleFileBytes = 10 * 1024 * 1024
	maxUploadFiles     = 10
)

var allowedFileContentTypes = map[string]string{".pdf": "application/pdf"}

func safeFilename(raw string) string {
	cleaned := strings.ReplaceAll(raw, "\\", "/")
	if idx := strings.LastIndex(cleaned, "/"); idx >= 0 {
		cleaned = cleaned[idx+1:]
	}
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return "document.pdf"
	}
	if len(cleaned) > 200 {
		return cleaned[:200]
	}
	return cleaned
}

func newHexID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func (s *Server) extractWithStorage(w http.ResponseWriter, r *http.Request, contentType string) {
	_, params, err := mime.ParseMediaType(contentType)
	if err != nil || params["boundary"] == "" {
		fail(w, 422, "Upload files as multipart/form-data.")
		return
	}
	rawBody, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 101<<20))
	if err != nil {
		fail(w, 413, "Uploaded payload exceeds the maximum allowed size.")
		return
	}

	uploadID, err := newHexID()
	if err != nil {
		fail(w, 500, "Could not create an upload identifier.")
		return
	}

	mr := multipart.NewReader(bytes.NewReader(rawBody), params["boundary"])
	var staged []ClaimFile
	cleanupStaged := func() {
		bgCtx := context.Background()
		for _, f := range staged {
			_ = s.Storage.Delete(bgCtx, f.StorageKey)
		}
		if len(staged) > 0 && s.DB != nil {
			_ = s.DB.Where("upload_id = ? AND claim_id IS NULL", uploadID).Delete(&ClaimFile{}).Error
		}
	}

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			cleanupStaged()
			fail(w, 422, "Could not parse uploaded multipart files.")
			return
		}
		if part.FormName() != "files" {
			_ = part.Close()
			continue
		}
		if len(staged) >= maxUploadFiles {
			_ = part.Close()
			cleanupStaged()
			fail(w, 422, "Upload 1-10 documents per claim.")
			return
		}
		data, err := io.ReadAll(io.LimitReader(part, maxSingleFileBytes+1))
		_ = part.Close()
		if err != nil {
			cleanupStaged()
			fail(w, 422, "Could not read uploaded file.")
			return
		}
		if len(data) == 0 || len(data) > maxSingleFileBytes {
			cleanupStaged()
			fail(w, 422, "Each document must be nonempty and at most 10 MB.")
			return
		}
		name := safeFilename(part.FileName())
		ext := strings.ToLower(filepath.Ext(name))
		ct, ok := allowedFileContentTypes[ext]
		if !ok {
			cleanupStaged()
			fail(w, 422, "Only PDF documents are supported.")
			return
		}
		fileID, err := newHexID()
		if err != nil {
			cleanupStaged()
			fail(w, 500, "Could not create a file identifier.")
			return
		}
		key := fmt.Sprintf("staging/%s/%s%s", uploadID, fileID, ext)
		sum := sha256.Sum256(data)
		if err := s.Storage.Put(r.Context(), key, bytes.NewReader(data), int64(len(data)), ct); err != nil {
			cleanupStaged()
			fail(w, 500, "Could not persist uploaded document.")
			return
		}
		staged = append(staged, ClaimFile{
			ID:          fileID,
			UploadID:    uploadID,
			Filename:    name,
			StorageKey:  key,
			ContentType: ct,
			SizeBytes:   int64(len(data)),
			SHA256:      hex.EncodeToString(sum[:]),
			CreatedAt:   time.Now().UTC(),
		})
	}

	if len(staged) == 0 {
		fail(w, 422, "Upload 1-10 documents per claim.")
		return
	}

	if user, ok := auth.UserFromContext(r.Context()); ok {
		for i := range staged {
			staged[i].OwnerID = &user.ID
		}
	}
	if err := s.DB.WithContext(r.Context()).Create(&staged).Error; err != nil {
		cleanupStaged()
		fail(w, 500, "Could not save uploaded document metadata.")
		return
	}

	var workerResult map[string]any
	if err := s.Worker.call(r.Context(), "POST", "/internal/extract", contentType, bytes.NewReader(rawBody), &workerResult); err != nil {
		cleanupStaged()
		workerFailure(w, err)
		return
	}
	if workerResult == nil {
		workerResult = map[string]any{}
	}
	workerResult["upload_id"] = uploadID
	workerResult["files"] = staged
	send(w, 200, workerResult)
}

func (s *Server) serveClaimFile(w http.ResponseWriter, r *http.Request) {
	if s.Storage == nil {
		fail(w, 404, "Original document storage is not enabled.")
		return
	}
	claim, ok := s.loadClaim(w, r)
	if !ok {
		return
	}
	ref := strings.TrimSpace(r.PathValue("file"))
	if decoded, err := hex.DecodeString(ref); err != nil || len(decoded) != 16 {
		fail(w, 404, "File not found.")
		return
	}
	var file ClaimFile
	err := s.DB.WithContext(r.Context()).
		Where("claim_id = ? AND id = ?", claim.ID, ref).
		First(&file).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		fail(w, 404, "File not found.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not load file metadata.")
		return
	}
	rc, err := s.Storage.Get(r.Context(), file.StorageKey)
	if errors.Is(err, storage.ErrNotFound) {
		fail(w, 404, "Stored document was not found.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not read stored document.")
		return
	}
	defer rc.Close()

	w.Header().Set("Content-Type", file.ContentType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": file.Filename}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Security-Policy", "frame-ancestors 'self'")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, rc)
}
