package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Server) deleteClaim(w http.ResponseWriter, r *http.Request) {
	s.deleteClaims(w, r, false)
}

func (s *Server) deleteAllClaims(w http.ResponseWriter, r *http.Request) {
	s.deleteClaims(w, r, true)
}

func (s *Server) deleteClaims(w http.ResponseWriter, r *http.Request, all bool) {
	var input struct {
		Confirmation string `json:"confirmation"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	expected := "DELETE_CLAIM"
	if all {
		expected = "DELETE_ALL_CLAIMS"
	}
	if input.Confirmation != expected {
		fail(w, 422, "Explicit deletion confirmation is required.")
		return
	}
	var files []ClaimFile
	var deleted int64
	err := s.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := lockClaimCollection(tx, true); err != nil {
			return err
		}
		query := tx.Model(&Claim{}).Scopes(s.claimScope(r.Context()))
		if !all {
			query = query.Where("claims.id = ?", r.PathValue("id"))
		}
		var ids []string
		if err := query.Clauses(clause.Locking{Strength: "UPDATE"}).Pluck("claims.id", &ids).Error; err != nil {
			return err
		}
		if len(ids) == 0 {
			if !all {
				return gorm.ErrRecordNotFound
			}
			return nil
		}
		if err := tx.Where("claim_id IN ?", ids).Find(&files).Error; err != nil {
			return err
		}
		// Keep inaccessible cleanup records until object deletion succeeds. A blank
		// upload ID prevents deleted attachments from being bound to a new claim.
		if err := tx.Model(&ClaimFile{}).Where("claim_id IN ?", ids).Updates(map[string]any{
			"claim_id": nil, "upload_id": "", "created_at": time.Now().UTC().Add(-DefaultStagedUploadTTL),
		}).Error; err != nil {
			return err
		}
		if err := tx.Where("claim_id IN ?", ids).Delete(&Review{}).Error; err != nil {
			return err
		}
		result := tx.Where("id IN ?", ids).Delete(&Claim{})
		deleted = result.RowsAffected
		return result.Error
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		fail(w, 404, "Claim not found.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not delete claims.")
		return
	}
	// Complete cleanup even if the client disconnects after the database commit.
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cleanupFailures := 0
	for _, file := range files {
		if s.Storage != nil {
			if err := s.Storage.Delete(ctx, file.StorageKey); err != nil {
				cleanupFailures++
				continue
			}
		}
		if err := s.DB.WithContext(ctx).Where("id = ? AND claim_id IS NULL AND upload_id = ''", file.ID).Delete(&ClaimFile{}).Error; err != nil {
			cleanupFailures++
		}
	}
	send(w, 200, map[string]any{"deleted_claims": deleted, "cleanup_failures": cleanupFailures})
}
