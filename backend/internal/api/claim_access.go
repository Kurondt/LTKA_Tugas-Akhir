package api

import (
	"context"
	"net/http"
	"sentinel/backend/internal/auth"

	"gorm.io/gorm"
)

// Claims without an owner remain admin-only when authentication is enabled.
func (s *Server) claimScope(ctx context.Context) func(*gorm.DB) *gorm.DB {
	return func(db *gorm.DB) *gorm.DB {
		if !s.AuthEnabled {
			return db
		}
		user, ok := auth.UserFromContext(ctx)
		if !ok {
			return db.Where("1 = 0")
		}
		if user.Role == auth.RoleAdmin {
			return db
		}
		return db.Where("claims.owner_id = ?", user.ID)
	}
}

func (s *Server) uploadScope(r *http.Request) func(*gorm.DB) *gorm.DB {
	return func(db *gorm.DB) *gorm.DB {
		if !s.AuthEnabled {
			return db
		}
		// Even admins may only bind their own staged uploads.
		user, ok := auth.UserFromContext(r.Context())
		if !ok {
			return db.Where("1 = 0")
		}
		return db.Where("owner_id = ?", user.ID)
	}
}

func lockClaimCollection(tx *gorm.DB, exclusive bool) error {
	function := "pg_advisory_xact_lock_shared"
	if exclusive {
		function = "pg_advisory_xact_lock"
	}
	return tx.Exec("SELECT " + function + "(hashtextextended('sentinel:claims', 0))").Error
}
