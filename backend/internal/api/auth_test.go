package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sentinel/backend/internal/auth"
	"strings"
	"testing"
)

func TestPasswordHashAndVerify(t *testing.T) {
	hash, err := auth.HashPassword("strong-password-123")
	if err != nil {
		t.Fatal(err)
	}
	if !auth.VerifyPassword("strong-password-123", hash) {
		t.Fatal("valid password rejected")
	}
	if auth.VerifyPassword("wrong-password", hash) {
		t.Fatal("invalid password accepted")
	}
	if _, err := auth.HashPassword("short"); err == nil {
		t.Fatal("short password should be rejected")
	}
}

func TestWorkerForwardsInternalToken(t *testing.T) {
	var seenToken string
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenToken = r.Header.Get("X-Internal-Token")
		send(w, 200, map[string]string{"status": "ok"})
	}))
	defer worker.Close()

	var out map[string]string
	err := NewWorkerWithToken(worker.URL, "super-secret-internal-token").JSON(context.Background(), "POST", "/internal/ai/check", nil, &out)
	if err != nil {
		t.Fatal(err)
	}
	if seenToken != "super-secret-internal-token" {
		t.Fatalf("expected X-Internal-Token to be forwarded, got %q", seenToken)
	}
}

func TestPostgresAuthRBACAndReviewerAuditTrail(t *testing.T) {
	db := testDB(t)
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/health" {
			send(w, 200, WorkerHealth{Status: "ok", DemoMode: true})
			return
		}
		if r.URL.Path == "/internal/knowledge/prepare" {
			send(w, 200, map[string]any{"chunks": []ReferenceChunk{{ID: "auth-ref-1", Filename: "policy.pdf", Page: 1, Text: "Guideline text"}}})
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
			RiskScore:    25,
			Priority:     "medium",
			AIStatus:     "completed",
			AnalysisMode: "ai",
			Disclaimer:   "Heuristic priority.",
		})
	}))
	defer worker.Close()

	srv := NewServer(db, NewWorker(worker.URL))
	srv.AuthEnabled = true
	if err := srv.Auth.EnsureUser(context.Background(), "verifier1", "Dr. Sari", auth.RoleVerifier, "verifier-pass-123"); err != nil {
		t.Fatal(err)
	}
	if err := srv.Auth.EnsureUser(context.Background(), "admin1", "Admin Utama", auth.RoleAdmin, "admin-pass-123"); err != nil {
		t.Fatal(err)
	}
	// Idempotent EnsureUser must not error on duplicate username.
	if err := srv.Auth.EnsureUser(context.Background(), "admin1", "Admin Utama", auth.RoleAdmin, "admin-pass-123"); err != nil {
		t.Fatal(err)
	}

	handler := srv.Handler()

	// Public health endpoint works without session.
	code, raw := request(t, handler, "GET", "/api/health", nil)
	if code != 200 || !bytes.Contains(raw, []byte(`"auth_enabled":true`)) {
		t.Fatalf("health: %d %s", code, raw)
	}

	// Protected endpoints reject unauthenticated requests with 401.
	for _, path := range []string{"/api/claims", "/api/knowledge", "/api/auth/me"} {
		code, _ = request(t, handler, "GET", path, nil)
		if code != 401 {
			t.Fatalf("%s without session: expected 401, got %d", path, code)
		}
	}

	// Helper to log in and capture cookie.
	login := func(username, password string) *http.Cookie {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"username": username, "password": password})
		r := httptest.NewRequest("POST", "/api/auth/login", bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("login %s failed: %d %s", username, w.Code, w.Body.String())
		}
		for _, c := range w.Result().Cookies() {
			if c.Name == auth.SessionCookieName {
				if !c.HttpOnly {
					t.Fatal("session cookie must be HttpOnly")
				}
				return c
			}
		}
		t.Fatal("missing session cookie")
		return nil
	}

	// Wrong password rejected with 401.
	code, _ = request(t, handler, "POST", "/api/auth/login", map[string]string{"username": "verifier1", "password": "wrong-password"})
	if code != 401 {
		t.Fatalf("wrong password: expected 401, got %d", code)
	}

	verifierCookie := login("verifier1", "verifier-pass-123")
	adminCookie := login("admin1", "admin-pass-123")

	authedRequest := func(cookie *http.Cookie, method, path, contentType string, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if contentType != "" {
			r.Header.Set("Content-Type", contentType)
		}
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}

	// /api/auth/me returns current user.
	rec := authedRequest(verifierCookie, "GET", "/api/auth/me", "", "")
	if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte(`"role":"verifier"`)) {
		t.Fatalf("me: %d %s", rec.Code, rec.Body.String())
	}

	// Verifier CANNOT upload or delete knowledge (403 Forbidden).
	rec = authedRequest(verifierCookie, "POST", "/api/knowledge", "multipart/form-data; boundary=test", "placeholder")
	if rec.Code != 403 {
		t.Fatalf("verifier POST /api/knowledge: expected 403, got %d", rec.Code)
	}
	rec = authedRequest(verifierCookie, "DELETE", "/api/knowledge/policy.pdf", "", "")
	if rec.Code != 403 {
		t.Fatalf("verifier DELETE /api/knowledge: expected 403, got %d", rec.Code)
	}
	rec = authedRequest(verifierCookie, "DELETE", "/api/knowledge", "application/json", `{"confirmation":"DELETE_ALL_REFERENCES"}`)
	if rec.Code != 403 {
		t.Fatalf("verifier cannot delete all references: %d %s", rec.Code, rec.Body.String())
	}
	rec = authedRequest(adminCookie, "DELETE", "/api/knowledge", "application/json", `{}`)
	if rec.Code != 422 {
		t.Fatalf("admin bulk deletion still requires confirmation: %d", rec.Code)
	}

	// Admin CAN upload, Verifier CAN inspect content, and Admin CAN delete knowledge.
	rec = authedRequest(adminCookie, "POST", "/api/knowledge", "multipart/form-data; boundary=test", "placeholder")
	if rec.Code != 200 {
		t.Fatalf("admin POST /api/knowledge: expected 200, got %d %s", rec.Code, rec.Body.String())
	}
	rec = authedRequest(verifierCookie, "GET", "/api/knowledge/policy.pdf", "", "")
	if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte(`"Guideline text"`)) {
		t.Fatalf("verifier GET /api/knowledge/policy.pdf: expected 200, got %d %s", rec.Code, rec.Body.String())
	}
	rec = authedRequest(adminCookie, "DELETE", "/api/knowledge/policy.pdf", "", "")
	if rec.Code != 200 {
		t.Fatalf("admin DELETE /api/knowledge: expected 200, got %d %s", rec.Code, rec.Body.String())
	}

	// Verifier creates a claim and records a review -> reviewer_id & reviewer_name auto-populated from session!
	rec = authedRequest(verifierCookie, "POST", "/api/claims", "application/json", `{"title":"Auth Claim","documents":[{"filename":"a.txt"}]}`)
	if rec.Code != 201 {
		t.Fatalf("create claim: %d %s", rec.Code, rec.Body.String())
	}
	var claim Claim
	_ = json.Unmarshal(rec.Body.Bytes(), &claim)

	rec = authedRequest(verifierCookie, "POST", "/api/claims/"+claim.ID+"/reviews", "application/json", `{"decision":"reviewed","note":"Verified by Dr. Sari."}`)
	if rec.Code != 201 {
		t.Fatalf("create review: %d %s", rec.Code, rec.Body.String())
	}
	var review Review
	_ = json.Unmarshal(rec.Body.Bytes(), &review)
	if review.ReviewerID == nil || *review.ReviewerID == "" || review.ReviewerName == nil || *review.ReviewerName != "Dr. Sari" {
		t.Fatalf("expected reviewer identity from session, got %+v", review)
	}

	// Verify latest_review in GET /api/claims includes reviewer_name.
	rec = authedRequest(verifierCookie, "GET", "/api/claims", "", "")
	if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte(`"reviewer_name":"Dr. Sari"`)) {
		t.Fatalf("claims list missing reviewer_name: %d %s", rec.Code, rec.Body.String())
	}

	// Logout revokes session -> subsequent /api/auth/me returns 401.
	rec = authedRequest(verifierCookie, "POST", "/api/auth/logout", "", "")
	if rec.Code != 200 {
		t.Fatalf("logout: %d %s", rec.Code, rec.Body.String())
	}
	rec = authedRequest(verifierCookie, "GET", "/api/auth/me", "", "")
	if rec.Code != 401 {
		t.Fatalf("after logout expected 401, got %d", rec.Code)
	}
}
