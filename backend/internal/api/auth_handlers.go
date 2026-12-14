package api

import (
	"errors"
	"net/http"
	"sentinel/backend/internal/auth"
	"strings"
	"time"
)

func (s *Server) sessionCookie(value string, expires time.Time, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    value,
		Path:     "/",
		HttpOnly: true,
		Secure:   s.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		Expires:  expires,
		MaxAge:   maxAge,
	}
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	if s.Auth == nil {
		fail(w, 503, "Authentication service is unavailable.")
		return
	}
	var input struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	user, token, expiresAt, err := s.Auth.Authenticate(r.Context(), input.Username, input.Password)
	if errors.Is(err, auth.ErrInvalidCredentials) {
		fail(w, 401, "Invalid username or password.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not complete authentication.")
		return
	}
	http.SetCookie(w, s.sessionCookie(token, expiresAt, int(time.Until(expiresAt).Seconds())))
	send(w, 200, map[string]any{"user": user.Public()})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	if s.Auth != nil {
		if cookie, err := r.Cookie(auth.SessionCookieName); err == nil && cookie.Value != "" {
			_ = s.Auth.RevokeToken(r.Context(), cookie.Value)
		}
	}
	http.SetCookie(w, s.sessionCookie("", time.Unix(0, 0), -1))
	send(w, 200, map[string]any{"status": "ok"})
}

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	if user, ok := auth.UserFromContext(r.Context()); ok {
		send(w, 200, map[string]any{"auth_enabled": s.AuthEnabled, "user": user.Public()})
		return
	}
	if s.AuthEnabled {
		fail(w, 401, "Authentication required.")
		return
	}
	send(w, 200, map[string]any{"auth_enabled": false, "user": nil})
}

func isPublicRoute(method, path string) bool {
	if method == "GET" && (path == "/api/health" || path == "/api/health/live") {
		return true
	}
	if method == "POST" && path == "/api/auth/login" {
		return true
	}
	return false
}

func isAdminOnlyRoute(method, path string) bool {
	if method == "POST" && path == "/api/knowledge" {
		return true
	}
	if method == "DELETE" && (path == "/api/knowledge" || strings.HasPrefix(path, "/api/knowledge/")) {
		return true
	}
	return false
}

func (s *Server) withAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions && r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			fail(w, 403, "Cross-site changes are not allowed.")
			return
		}
		if s.Auth != nil {
			if cookie, err := r.Cookie(auth.SessionCookieName); err == nil && cookie.Value != "" {
				if user, err := s.Auth.ValidateToken(r.Context(), cookie.Value); err == nil {
					r = r.WithContext(auth.WithUser(r.Context(), user))
				}
			}
		}
		if s.AuthEnabled && !isPublicRoute(r.Method, r.URL.Path) {
			user, ok := auth.UserFromContext(r.Context())
			if !ok {
				fail(w, 401, "Authentication required.")
				return
			}
			if isAdminOnlyRoute(r.Method, r.URL.Path) && user.Role != auth.RoleAdmin {
				fail(w, 403, "Admin role is required for this action.")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
