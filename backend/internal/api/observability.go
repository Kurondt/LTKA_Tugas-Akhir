package api

import (
	"log/slog"
	"net/http"
	"sync/atomic"
	"time"
)

type Metrics struct {
	requestsTotal atomic.Int64
	errors4xx     atomic.Int64
	errors5xx     atomic.Int64
}

func (m *Metrics) Snapshot(w *Worker) map[string]any {
	out := map[string]any{
		"http_requests_total": m.requestsTotal.Load(),
		"http_4xx_total":      m.errors4xx.Load(),
		"http_5xx_total":      m.errors5xx.Load(),
	}
	if w != nil {
		calls := w.callsTotal.Load()
		totalMs := w.durationMsTotal.Load()
		var avgMs int64
		if calls > 0 {
			avgMs = totalMs / calls
		}
		out["worker_calls_total"] = calls
		out["worker_errors_total"] = w.errorsTotal.Load()
		out["worker_avg_duration_ms"] = avgMs
	}
	return out
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (s *Server) liveness(w http.ResponseWriter, _ *http.Request) {
	send(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) metricsHandler(w http.ResponseWriter, _ *http.Request) {
	if s.Metrics == nil {
		send(w, http.StatusOK, map[string]any{})
		return
	}
	send(w, http.StatusOK, s.Metrics.Snapshot(s.Worker))
}

func (s *Server) withObservability(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		reqID := r.Header.Get("X-Request-Id")
		if reqID == "" || len(reqID) > 64 {
			if generated, err := newHexID(); err == nil {
				reqID = generated
			}
		}
		if reqID != "" {
			w.Header().Set("X-Request-Id", reqID)
		}
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)

		durationMs := time.Since(start).Milliseconds()
		if s.Metrics != nil {
			s.Metrics.requestsTotal.Add(1)
			if rec.status >= 400 && rec.status < 500 {
				s.Metrics.errors4xx.Add(1)
			} else if rec.status >= 500 {
				s.Metrics.errors5xx.Add(1)
			}
		}
		if s.Logger != nil {
			// Log route metadata only; never log cookies, credentials, query strings, or document text.
			s.Logger.LogAttrs(r.Context(), slog.LevelInfo, "http_request",
				slog.String("request_id", reqID),
				slog.String("method", r.Method),
				slog.String("path", r.URL.Path),
				slog.Int("status", rec.status),
				slog.Int64("duration_ms", durationMs),
			)
		}
	})
}
