package api

import (
	"context"
	"log/slog"
	"time"
)

const (
	DefaultMaintenanceInterval = time.Hour
	DefaultStagedUploadTTL     = 24 * time.Hour
)

// CleanupOrphanUploads deletes staged files that were never bound to a claim within olderThan.
func (s *Server) CleanupOrphanUploads(ctx context.Context, olderThan time.Duration) (int64, error) {
	if s.DB == nil {
		return 0, nil
	}
	cutoff := time.Now().UTC().Add(-olderThan)
	var orphans []ClaimFile
	if err := s.DB.WithContext(ctx).
		Where("claim_id IS NULL AND created_at < ?", cutoff).
		Find(&orphans).Error; err != nil {
		return 0, err
	}
	if len(orphans) == 0 {
		return 0, nil
	}
	var removed int64
	for _, f := range orphans {
		if s.Storage != nil {
			if err := s.Storage.Delete(ctx, f.StorageKey); err != nil {
				return removed, err
			}
		}
		res := s.DB.WithContext(ctx).Where("id = ? AND claim_id IS NULL", f.ID).Delete(&ClaimFile{})
		if res.Error != nil {
			return removed, res.Error
		}
		removed += res.RowsAffected
	}
	return removed, nil
}

// StartMaintenance periodically purges expired auth sessions and orphaned staged uploads until ctx is cancelled.
func (s *Server) StartMaintenance(ctx context.Context, interval, uploadTTL time.Duration) {
	if interval <= 0 {
		interval = DefaultMaintenanceInterval
	}
	if uploadTTL <= 0 {
		uploadTTL = DefaultStagedUploadTTL
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
				removedFiles, fileErr := s.CleanupOrphanUploads(runCtx, uploadTTL)
				var purgedSessions int64
				var sessErr error
				if s.Auth != nil {
					purgedSessions, sessErr = s.Auth.PurgeExpiredSessions(runCtx, time.Now().UTC())
				}
				cancel()
				if s.Logger != nil {
					if fileErr != nil {
						s.Logger.LogAttrs(ctx, slog.LevelWarn, "maintenance_orphan_cleanup_failed", slog.String("error", fileErr.Error()))
					}
					if sessErr != nil {
						s.Logger.LogAttrs(ctx, slog.LevelWarn, "maintenance_session_purge_failed", slog.String("error", sessErr.Error()))
					}
					if removedFiles > 0 || purgedSessions > 0 {
						s.Logger.LogAttrs(ctx, slog.LevelInfo, "maintenance_completed",
							slog.Int64("removed_orphan_files", removedFiles),
							slog.Int64("purged_sessions", purgedSessions),
						)
					}
				}
			}
		}
	}()
}
