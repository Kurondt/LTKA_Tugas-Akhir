package auth

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestPasswordValidationAndContextHelpers(t *testing.T) {
	if _, err := HashPassword("1234567"); err == nil {
		t.Fatal("expected error for short password")
	}
	encoded, err := HashPassword("valid-pass-2026")
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyPassword("valid-pass-2026", encoded) {
		t.Fatal("expected password verification to succeed")
	}
	if VerifyPassword("wrong-pass-2026", encoded) {
		t.Fatal("expected wrong password to fail")
	}
	for _, malformed := range []string{
		"",
		"plain",
		"bcrypt$10$aa$bb",
		"pbkdf2_sha256$100$aabb$ccdd",
		"pbkdf2_sha256$210000$not-hex$ccdd",
		"pbkdf2_sha256$210000$aabb$not-hex",
	} {
		if VerifyPassword("valid-pass-2026", malformed) {
			t.Errorf("malformed hash %q must not verify", malformed)
		}
	}

	if !ValidRole(RoleAdmin) || !ValidRole(RoleVerifier) || ValidRole("superuser") {
		t.Fatal("unexpected ValidRole behavior")
	}
	if HashToken("abc") == "abc" || len(HashToken("abc")) != 64 {
		t.Fatal("HashToken must return 64-char SHA-256 hex")
	}
	if _, ok := UserFromContext(context.Background()); ok {
		t.Fatal("empty context must not contain a user")
	}
	u := &User{ID: "u1", Username: "alice", Name: "Alice", Role: RoleVerifier}
	ctx := WithUser(context.Background(), u)
	got, ok := UserFromContext(ctx)
	if !ok || got.ID != "u1" || got.Public().Role != RoleVerifier {
		t.Fatalf("unexpected context user: %+v, %v", got, ok)
	}
}

func TestPostgresSessionExpiryAndPurge(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set TEST_DATABASE_URL to run PostgreSQL auth tests.")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&User{}, &Session{}); err != nil {
		t.Fatal(err)
	}
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() { tx.Rollback() })

	svc := NewService(tx)
	ctx := context.Background()
	if err := svc.EnsureUser(ctx, "auth_unit_user", "Auth Unit", RoleVerifier, "unit-pass-123"); err != nil {
		t.Fatal(err)
	}
	if err := svc.EnsureUser(ctx, "", "Invalid", RoleVerifier, "unit-pass-123"); err == nil {
		t.Fatal("expected error for empty username")
	}

	user, token, _, err := svc.Authenticate(ctx, "AUTH_UNIT_USER", "unit-pass-123")
	if err != nil || user.Username != "auth_unit_user" {
		t.Fatalf("authenticate failed: %+v, %v", user, err)
	}
	if _, err := svc.ValidateToken(ctx, token); err != nil {
		t.Fatalf("validate token failed: %v", err)
	}

	// Expire the session and ensure ValidateToken rejects it and PurgeExpiredSessions removes it.
	past := time.Now().UTC().Add(-time.Hour)
	if err := tx.Model(&Session{}).Where("token_hash = ?", HashToken(token)).Update("expires_at", past).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ValidateToken(ctx, token); !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("expected ErrInvalidSession for expired token, got %v", err)
	}
	purged, err := svc.PurgeExpiredSessions(ctx, time.Now().UTC())
	if err != nil || purged < 1 {
		t.Fatalf("expected >= 1 purged session, got %d, %v", purged, err)
	}
}
