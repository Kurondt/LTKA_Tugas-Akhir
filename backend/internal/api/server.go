package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type Server struct {
	DB          *gorm.DB
	Worker      *Worker
	DatasetPath string
}

func NewServer(db *gorm.DB, worker *Worker, datasetPath string) *Server {
	return &Server{db, worker, datasetPath}
}
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("POST /api/ai/check", func(w http.ResponseWriter, r *http.Request) { s.forward(w, r, "/internal/ai/check", nil) })
	mux.HandleFunc("POST /api/extract", func(w http.ResponseWriter, r *http.Request) { s.upload(w, r, false) })
	mux.HandleFunc("POST /api/knowledge", func(w http.ResponseWriter, r *http.Request) { s.upload(w, r, true) })
	mux.HandleFunc("GET /api/knowledge", s.knowledge)
	mux.HandleFunc("POST /api/claims", s.analyze)
	mux.HandleFunc("GET /api/claims", s.claims)
	mux.HandleFunc("GET /api/claims/{id}", s.claim)
	mux.HandleFunc("POST /api/claims/{id}/reviews", s.review)
	mux.HandleFunc("POST /api/chat", s.chat)
	mux.HandleFunc("GET /api/datasets/synthea", s.dataset)
	mux.HandleFunc("GET /api/datasets/synthea/{id}", s.dataset)
	mux.HandleFunc("GET /api/datasets/prepared", s.dataset)
	mux.HandleFunc("GET /api/datasets/prepared/{id}", s.dataset)
	return mux
}
func send(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func fail(w http.ResponseWriter, status int, detail any) {
	send(w, status, map[string]any{"detail": detail})
}
func workerFailure(w http.ResponseWriter, err error) {
	var upstream *WorkerError
	if errors.As(err, &upstream) {
		fail(w, upstream.Status, upstream.Detail)
		return
	}
	fail(w, 500, "The request could not be processed.")
}
func readJSON(w http.ResponseWriter, r *http.Request, value any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		fail(w, 422, "Expected a valid JSON object with supported fields.")
		return false
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		fail(w, 422, "Supply exactly one JSON object.")
		return false
	}
	return true
}
func (s *Server) forward(w http.ResponseWriter, r *http.Request, path string, input any) {
	var result json.RawMessage
	if err := s.Worker.JSON(r.Context(), "POST", path, input, &result); err != nil {
		workerFailure(w, err)
		return
	}
	send(w, 200, result)
}
func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	db, err := s.DB.DB()
	if err != nil || db.PingContext(ctx) != nil {
		fail(w, 503, "PostgreSQL is unavailable.")
		return
	}
	var chunks int64
	if err = s.DB.WithContext(ctx).Model(&ReferenceChunk{}).Count(&chunks).Error; err != nil {
		fail(w, 503, "PostgreSQL is unavailable.")
		return
	}
	var worker WorkerHealth
	workerErr := s.Worker.JSON(ctx, "GET", "/internal/health", nil, &worker)
	status := "ok"
	if workerErr != nil {
		status = "degraded"
	}
	send(w, 200, map[string]any{"status": status, "database": "postgresql", "orm": "GORM", "ai_available": workerErr == nil, "ai_configured": worker.AIConfigured, "model": worker.Model, "vision_enabled": worker.VisionEnabled, "demo_mode": worker.DemoMode, "ai_required": !worker.DemoMode, "retrieval": "BM25", "reference_chunks": chunks})
}
func (s *Server) upload(w http.ResponseWriter, r *http.Request, knowledge bool) {
	contentType := r.Header.Get("Content-Type")
	if !strings.HasPrefix(contentType, "multipart/form-data;") {
		fail(w, 422, "Upload files as multipart/form-data.")
		return
	}
	path := "/internal/extract"
	if knowledge {
		path = "/internal/knowledge/prepare"
	}
	body := http.MaxBytesReader(w, r.Body, 101<<20)
	if !knowledge {
		var result json.RawMessage
		if err := s.Worker.call(r.Context(), "POST", path, contentType, body, &result); err != nil {
			workerFailure(w, err)
			return
		}
		send(w, 200, result)
		return
	}
	var prepared struct {
		Chunks []ReferenceChunk `json:"chunks"`
	}
	if err := s.Worker.call(r.Context(), "POST", path, contentType, body, &prepared); err != nil {
		workerFailure(w, err)
		return
	}
	if len(prepared.Chunks) == 0 {
		fail(w, 422, "No reference text was found.")
		return
	}
	if err := s.DB.WithContext(r.Context()).Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(prepared.Chunks, 100).Error; err != nil {
		fail(w, 500, "Could not save references.")
		return
	}
	var total int64
	if err := s.DB.WithContext(r.Context()).Model(&ReferenceChunk{}).Count(&total).Error; err != nil {
		fail(w, 500, "References were saved, but the total could not be loaded. Refresh the collection.")
		return
	}
	send(w, 200, map[string]any{"processed_chunks": len(prepared.Chunks), "total_chunks": total})
}
func (s *Server) knowledge(w http.ResponseWriter, r *http.Request) {
	type Summary struct {
		Filename string `json:"filename"`
		Pages    int64  `json:"pages"`
		Chunks   int64  `json:"chunks"`
	}
	result := []Summary{}
	if err := s.DB.WithContext(r.Context()).Model(&ReferenceChunk{}).Select("filename, COUNT(DISTINCT page) AS pages, COUNT(*) AS chunks").Group("filename").Order("filename").Scan(&result).Error; err != nil {
		fail(w, 500, "Could not load references.")
		return
	}
	send(w, 200, result)
}
func (s *Server) analyze(w http.ResponseWriter, r *http.Request) {
	var request ClaimRequest
	if !readJSON(w, r, &request) {
		return
	}
	request.Title = strings.TrimSpace(request.Title)
	if utf8.RuneCountInString(request.Title) < 1 || utf8.RuneCountInString(request.Title) > 200 || len(request.Documents) < 1 || len(request.Documents) > 10 {
		fail(w, 422, "Provide a title of 1-200 characters and 1-10 documents.")
		return
	}
	history := []HistoryEntry{}
	chunks := []ReferenceChunk{}
	if err := s.DB.WithContext(r.Context()).Model(&Claim{}).Select("id,title,documents").Order("created_at,id").Find(&history).Error; err != nil {
		fail(w, 500, "Could not load claim history.")
		return
	}
	if err := s.DB.WithContext(r.Context()).Order("id").Find(&chunks).Error; err != nil {
		fail(w, 500, "Could not load references.")
		return
	}
	var report Report
	if err := s.Worker.JSON(r.Context(), "POST", "/internal/analyze", map[string]any{"claim": request, "history": history, "chunks": chunks}, &report); err != nil {
		workerFailure(w, err)
		return
	}
	if len(report.Documents) == 0 || report.Findings == nil || report.Warnings == nil || report.References == nil || report.RiskScore < 0 || report.RiskScore > 100 || (report.Priority != "low" && report.Priority != "medium" && report.Priority != "high") || report.Disclaimer == "" {
		fail(w, 502, "The AI worker returned an incomplete report.")
		return
	}
	identifier := make([]byte, 16)
	if _, err := rand.Read(identifier); err != nil {
		fail(w, 500, "Could not create a claim identifier.")
		return
	}
	claim := Claim{ID: hex.EncodeToString(identifier), CreatedAt: time.Now().UTC(), Title: request.Title, Report: report}
	if err := s.DB.WithContext(r.Context()).Create(&claim).Error; err != nil {
		fail(w, 500, "Could not save the analyzed claim.")
		return
	}
	send(w, 201, claim)
}
func (s *Server) claims(w http.ResponseWriter, r *http.Request) {
	type Summary struct {
		ID        string    `json:"id"`
		CreatedAt time.Time `json:"created_at"`
		Title     string    `json:"title"`
		RiskScore int       `json:"risk_score"`
		Priority  string    `json:"priority"`
		AIStatus  string    `json:"ai_status"`
		Findings  []Finding `json:"findings" gorm:"serializer:json;type:jsonb"`
	}
	result := []Summary{}
	if err := s.DB.WithContext(r.Context()).Model(&Claim{}).Select("id,created_at,title,risk_score,priority,ai_status,findings").Order("created_at DESC,id").Find(&result).Error; err != nil {
		fail(w, 500, "Could not load claims.")
		return
	}
	send(w, 200, result)
}
func (s *Server) loadClaim(w http.ResponseWriter, r *http.Request) (Claim, bool) {
	var claim Claim
	err := s.DB.WithContext(r.Context()).Preload("Reviews", func(db *gorm.DB) *gorm.DB { return db.Order("id") }).First(&claim, "id = ?", r.PathValue("id")).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		fail(w, 404, "Claim not found.")
		return claim, false
	}
	if err != nil {
		fail(w, 500, "Could not load the claim.")
		return claim, false
	}
	return claim, true
}
func (s *Server) claim(w http.ResponseWriter, r *http.Request) {
	if claim, ok := s.loadClaim(w, r); ok {
		send(w, 200, claim)
	}
}
func (s *Server) review(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Decision string `json:"decision"`
		Note     string `json:"note"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	input.Note = strings.TrimSpace(input.Note)
	if (input.Decision != "needs_review" && input.Decision != "reviewed") || utf8.RuneCountInString(input.Note) < 3 || utf8.RuneCountInString(input.Note) > 4000 {
		fail(w, 422, "Select a supported decision and write a note of 3-4000 characters.")
		return
	}
	claim, ok := s.loadClaim(w, r)
	if !ok {
		return
	}
	review := Review{ClaimID: claim.ID, CreatedAt: time.Now().UTC(), Decision: input.Decision, Note: input.Note}
	if err := s.DB.WithContext(r.Context()).Create(&review).Error; err != nil {
		fail(w, 500, "Could not save the review.")
		return
	}
	send(w, 201, review)
}
func (s *Server) chat(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Question string  `json:"question"`
		ClaimID  *string `json:"claim_id"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	input.Question = strings.TrimSpace(input.Question)
	if utf8.RuneCountInString(input.Question) < 3 || utf8.RuneCountInString(input.Question) > 2000 {
		fail(w, 422, "Write a question of 3-2000 characters.")
		return
	}
	docs := []Document{}
	chunks := []ReferenceChunk{}
	if input.ClaimID != nil && *input.ClaimID != "" {
		r.SetPathValue("id", *input.ClaimID)
		claim, ok := s.loadClaim(w, r)
		if !ok {
			return
		}
		docs = claim.Documents
	}
	if err := s.DB.WithContext(r.Context()).Order("id").Find(&chunks).Error; err != nil {
		fail(w, 500, "Could not load references.")
		return
	}
	s.forward(w, r, "/internal/chat", map[string]any{"question": input.Question, "documents": docs, "chunks": chunks})
}
func (s *Server) dataset(w http.ResponseWriter, r *http.Request) {
	raw, err := os.ReadFile(s.DatasetPath)
	if errors.Is(err, os.ErrNotExist) {
		fail(w, 404, "Prepare a dataset first: uv run python -m scripts.prepare_cms --download. Set DATASET_PATH to the prepared cases.json file.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not read the prepared dataset.")
		return
	}
	var data struct {
		Manifest json.RawMessage `json:"manifest"`
		Cases    []struct {
			ID        string          `json:"id"`
			Title     string          `json:"title"`
			Documents []Document      `json:"documents"`
			Benchmark json.RawMessage `json:"benchmark"`
		} `json:"cases"`
	}
	if json.Unmarshal(raw, &data) != nil || data.Manifest == nil || data.Cases == nil {
		fail(w, 500, "The prepared dataset is invalid. Prepare it again.")
		return
	}
	if id := r.PathValue("id"); id != "" {
		for _, item := range data.Cases {
			if item.ID == id {
				send(w, 200, item)
				return
			}
		}
		fail(w, 404, "Dataset case not found.")
		return
	}
	cases := make([]map[string]string, 0, len(data.Cases))
	for _, item := range data.Cases {
		cases = append(cases, map[string]string{"id": item.ID, "title": item.Title})
	}
	send(w, 200, map[string]any{"manifest": data.Manifest, "cases": cases})
}
