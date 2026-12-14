package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"sentinel/backend/internal/auth"
	"sentinel/backend/internal/storage"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type Server struct {
	DB           *gorm.DB
	Worker       *Worker
	Auth         *auth.Service
	AuthEnabled  bool
	CookieSecure bool
	Storage      storage.Storage
	Logger       *slog.Logger
	Metrics      *Metrics
}

func NewServer(db *gorm.DB, worker *Worker) *Server {
	return &Server{
		DB:      db,
		Worker:  worker,
		Auth:    auth.NewService(db),
		Metrics: &Metrics{},
	}
}
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("GET /api/health/live", s.liveness)
	mux.HandleFunc("GET /api/metrics", s.metricsHandler)
	mux.HandleFunc("POST /api/auth/login", s.login)
	mux.HandleFunc("POST /api/auth/logout", s.logout)
	mux.HandleFunc("GET /api/auth/me", s.me)
	mux.HandleFunc("POST /api/ai/check", func(w http.ResponseWriter, r *http.Request) { s.forward(w, r, "/internal/ai/check", nil) })
	mux.HandleFunc("POST /api/extract", func(w http.ResponseWriter, r *http.Request) { s.upload(w, r, false) })
	mux.HandleFunc("POST /api/knowledge", func(w http.ResponseWriter, r *http.Request) { s.upload(w, r, true) })
	mux.HandleFunc("GET /api/knowledge", s.knowledge)
	mux.HandleFunc("DELETE /api/knowledge", s.deleteAllKnowledge)
	mux.HandleFunc("GET /api/knowledge/{filename}", s.knowledgeDocument)
	mux.HandleFunc("GET /api/knowledge/files/{file}", s.serveReferenceFile)
	mux.HandleFunc("DELETE /api/knowledge/{filename}", s.deleteKnowledge)
	mux.HandleFunc("POST /api/claims", s.analyze)
	mux.HandleFunc("GET /api/claims", s.claims)
	mux.HandleFunc("DELETE /api/claims", s.deleteAllClaims)
	mux.HandleFunc("DELETE /api/claims/{id}", s.deleteClaim)
	mux.HandleFunc("GET /api/claims/{id}", s.claim)
	mux.HandleFunc("GET /api/claims/{id}/files/{file}", s.serveClaimFile)
	mux.HandleFunc("POST /api/claims/{id}/reviews", s.review)
	mux.HandleFunc("POST /api/chat", s.chat)
	return s.withObservability(s.withAuth(mux))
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
	send(w, 200, map[string]any{"status": status, "database": "postgresql", "orm": "GORM", "ai_available": workerErr == nil, "ai_configured": worker.AIConfigured, "model": worker.Model, "vision_enabled": worker.VisionEnabled, "demo_mode": worker.DemoMode, "ai_required": !worker.DemoMode, "retrieval": "BM25", "reference_chunks": chunks, "auth_enabled": s.AuthEnabled})
}
func (s *Server) upload(w http.ResponseWriter, r *http.Request, knowledge bool) {
	contentType := r.Header.Get("Content-Type")
	if !strings.HasPrefix(contentType, "multipart/form-data;") {
		fail(w, 422, "Upload files as multipart/form-data.")
		return
	}
	if !knowledge && s.Storage != nil && s.DB != nil {
		s.extractWithStorage(w, r, contentType)
		return
	}
	if knowledge && s.Storage != nil && s.DB != nil {
		s.indexReferencePDFs(w, r)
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
	if err := s.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := lockKnowledgeCollection(tx, false); err != nil {
			return err
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(prepared.Chunks, 100).Error
	}); err != nil {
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
func (s *Server) knowledgeDocument(w http.ResponseWriter, r *http.Request) {
	filename := strings.TrimSpace(r.PathValue("filename"))
	if filename == "" || utf8.RuneCountInString(filename) > 200 {
		fail(w, 422, "Provide a valid reference filename.")
		return
	}
	chunks := []ReferenceChunk{}
	if err := s.DB.WithContext(r.Context()).Where("filename = ?", filename).Order("page ASC, id ASC").Find(&chunks).Error; err != nil {
		fail(w, 500, "Could not load reference content.")
		return
	}
	if len(chunks) == 0 {
		fail(w, 404, "Reference not found.")
		return
	}
	seenPages := make(map[int]struct{})
	for _, chunk := range chunks {
		seenPages[chunk.Page] = struct{}{}
	}
	var file ReferenceFile
	var original *ReferenceFile
	if s.Storage != nil {
		err := s.DB.WithContext(r.Context()).First(&file, "filename = ?", filename).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			fail(w, 500, "Could not load original reference metadata.")
			return
		}
		if err == nil {
			original = &file
		}
	}
	send(w, 200, map[string]any{
		"filename": filename,
		"pages":    len(seenPages),
		"chunks":   chunks,
		"file":     original,
	})
}
func (s *Server) deleteKnowledge(w http.ResponseWriter, r *http.Request) {
	filename := strings.TrimSpace(r.PathValue("filename"))
	if filename == "" || utf8.RuneCountInString(filename) > 200 {
		fail(w, 422, "Provide a valid reference filename.")
		return
	}
	var deleted int64
	var total int64
	var original ReferenceFile
	err := s.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := lockKnowledgeCollection(tx, false); err != nil {
			return err
		}
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", filename).Error; err != nil {
			return err
		}
		if err := tx.First(&original, "filename = ?", filename).Error; err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		res := tx.Where("filename = ?", filename).Delete(&ReferenceChunk{})
		if res.Error != nil {
			return res.Error
		}
		deleted = res.RowsAffected
		if deleted == 0 {
			return gorm.ErrRecordNotFound
		}
		if err := tx.Where("filename = ?", filename).Delete(&ReferenceFile{}).Error; err != nil {
			return err
		}
		return tx.Model(&ReferenceChunk{}).Count(&total).Error
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		fail(w, 404, "Reference not found.")
		return
	}
	if err != nil {
		fail(w, 500, "Could not delete the reference.")
		return
	}
	if original.StorageKey != "" && s.Storage != nil {
		s.removeReferenceObject(original.StorageKey)
	}
	send(w, 200, map[string]any{"filename": filename, "deleted_chunks": deleted, "total_chunks": total})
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
	if request.UploadID != nil {
		uid := strings.TrimSpace(*request.UploadID)
		var count int64
		if err := s.DB.WithContext(r.Context()).Model(&ClaimFile{}).Scopes(s.uploadScope(r)).Where("upload_id = ? AND claim_id IS NULL", uid).Count(&count).Error; err != nil {
			fail(w, 500, "Could not validate the upload.")
			return
		}
		if uid == "" || count == 0 {
			fail(w, 404, "Upload not found or already used.")
			return
		}
	}
	history, err := loadCandidateHistory(r.Context(), s.DB, request.Documents, s.claimScope(r.Context()))
	if err != nil {
		fail(w, 500, "Could not load claim history.")
		return
	}
	chunks, err := loadClaimCandidateChunks(r.Context(), s.DB, request.Documents)
	if err != nil {
		fail(w, 500, "Could not load references.")
		return
	}
	workerClaim := map[string]any{
		"title":     request.Title,
		"documents": request.Documents,
	}
	if request.UseAI != nil {
		workerClaim["use_ai"] = *request.UseAI
	}
	var report Report
	if err := s.Worker.JSON(r.Context(), "POST", "/internal/analyze", map[string]any{"claim": workerClaim, "history": history, "chunks": chunks}, &report); err != nil {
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
	if user, ok := auth.UserFromContext(r.Context()); ok {
		claim.OwnerID = &user.ID
	}
	lookupKeys := extractLookupKeys(claim.ID, claim.Documents)
	if err := s.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := lockClaimCollection(tx, false); err != nil {
			return err
		}
		if err := tx.Create(&claim).Error; err != nil {
			return err
		}
		if len(lookupKeys) > 0 {
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&lookupKeys).Error; err != nil {
				return err
			}
		}
		if request.UploadID != nil && strings.TrimSpace(*request.UploadID) != "" {
			uid := strings.TrimSpace(*request.UploadID)
			result := tx.Model(&ClaimFile{}).Scopes(s.uploadScope(r)).
				Where("upload_id = ? AND claim_id IS NULL", uid).
				Update("claim_id", claim.ID)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return gorm.ErrRecordNotFound
			}
			if err := tx.Where("claim_id = ?", claim.ID).Order("created_at, id").Find(&claim.Files).Error; err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			fail(w, 404, "Upload not found or already used.")
			return
		}
		fail(w, 500, "Could not save the analyzed claim.")
		return
	}
	send(w, 201, claim)
}
func escapeLike(value string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(value)
}

func (s *Server) claims(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	sortKey := strings.TrimSpace(q.Get("sort"))
	orderClause := "claims.created_at DESC, claims.id ASC"
	switch sortKey {
	case "", "created_desc":
		orderClause = "claims.created_at DESC, claims.id ASC"
	case "score_desc":
		orderClause = "claims.risk_score DESC, claims.created_at DESC, claims.id ASC"
	case "priority_desc":
		orderClause = "CASE claims.priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC, claims.risk_score DESC, claims.created_at DESC, claims.id ASC"
	default:
		fail(w, 422, "Unsupported sort option. Use created_desc, score_desc, or priority_desc.")
		return
	}

	priority := strings.TrimSpace(q.Get("priority"))
	if priority != "" && priority != "high" && priority != "medium" && priority != "low" {
		fail(w, 422, "Unsupported priority filter. Use high, medium, or low.")
		return
	}

	reviewStatus := strings.TrimSpace(q.Get("review_status"))
	switch reviewStatus {
	case "", "unreviewed", "needs_review", "reviewed", "acknowledged_resubmission":
	default:
		fail(w, 422, "Unsupported review_status filter. Use unreviewed, needs_review, reviewed, or acknowledged_resubmission.")
		return
	}

	search := strings.TrimSpace(q.Get("search"))
	if utf8.RuneCountInString(search) > 200 {
		fail(w, 422, "Search query must be at most 200 characters.")
		return
	}

	limit := 0
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		parsed, err := strconv.Atoi(rawLimit)
		if err != nil || parsed < 1 || parsed > 100 {
			fail(w, 422, "Limit must be an integer between 1 and 100.")
			return
		}
		limit = parsed
	}

	offset := 0
	if rawOffset := strings.TrimSpace(q.Get("offset")); rawOffset != "" {
		parsed, err := strconv.Atoi(rawOffset)
		if err != nil || parsed < 0 {
			fail(w, 422, "Offset must be a non-negative integer.")
			return
		}
		offset = parsed
	}

	base := s.DB.WithContext(r.Context()).Table("claims").Scopes(s.claimScope(r.Context())).
		Joins("LEFT JOIN LATERAL (SELECT id, created_at, decision, note, related_claim_id, reviewer_name FROM reviews WHERE reviews.claim_id = claims.id ORDER BY created_at DESC, id DESC LIMIT 1) AS lr ON true")
	if priority != "" {
		base = base.Where("claims.priority = ?", priority)
	}
	if reviewStatus == "unreviewed" {
		base = base.Where("lr.id IS NULL")
	} else if reviewStatus != "" {
		base = base.Where("lr.decision = ?", reviewStatus)
	}
	if search != "" {
		pattern := "%" + escapeLike(search) + "%"
		base = base.Where("claims.title ILIKE ? ESCAPE '\\'", pattern)
	}

	var total int64
	if err := base.Session(&gorm.Session{}).Count(&total).Error; err != nil {
		fail(w, 500, "Could not load claims.")
		return
	}

	type claimListRow struct {
		ID                 string     `gorm:"column:id"`
		CreatedAt          time.Time  `gorm:"column:created_at"`
		Title              string     `gorm:"column:title"`
		RiskScore          int        `gorm:"column:risk_score"`
		Priority           string     `gorm:"column:priority"`
		AIStatus           string     `gorm:"column:ai_status"`
		Findings           []Finding  `gorm:"column:findings;serializer:json;type:jsonb"`
		ReviewID           *uint64    `gorm:"column:review_id"`
		ReviewCreatedAt    *time.Time `gorm:"column:review_created_at"`
		ReviewDecision     *string    `gorm:"column:review_decision"`
		ReviewNote         *string    `gorm:"column:review_note"`
		ReviewRelatedClaim *string    `gorm:"column:review_related_claim_id"`
		ReviewReviewerName *string    `gorm:"column:review_reviewer_name"`
	}

	query := base.Session(&gorm.Session{}).
		Select("claims.id, claims.created_at, claims.title, claims.risk_score, claims.priority, claims.ai_status, claims.findings, lr.id AS review_id, lr.created_at AS review_created_at, lr.decision AS review_decision, lr.note AS review_note, lr.related_claim_id AS review_related_claim_id, lr.reviewer_name AS review_reviewer_name").
		Order(orderClause)
	if limit > 0 {
		query = query.Limit(limit)
	}
	if offset > 0 {
		query = query.Offset(offset)
	}

	rows := []claimListRow{}
	if err := query.Find(&rows).Error; err != nil {
		fail(w, 500, "Could not load claims.")
		return
	}

	result := make([]ClaimSummary, 0, len(rows))
	for _, row := range rows {
		findings := row.Findings
		if findings == nil {
			findings = []Finding{}
		}
		summary := ClaimSummary{
			ID:        row.ID,
			CreatedAt: row.CreatedAt,
			Title:     row.Title,
			RiskScore: row.RiskScore,
			Priority:  row.Priority,
			AIStatus:  row.AIStatus,
			Findings:  findings,
		}
		if row.ReviewID != nil && row.ReviewCreatedAt != nil && row.ReviewDecision != nil && row.ReviewNote != nil {
			summary.LatestReview = &ReviewSummary{
				ID:             *row.ReviewID,
				CreatedAt:      *row.ReviewCreatedAt,
				Decision:       *row.ReviewDecision,
				Note:           *row.ReviewNote,
				RelatedClaimID: row.ReviewRelatedClaim,
				ReviewerName:   row.ReviewReviewerName,
			}
		}
		result = append(result, summary)
	}
	w.Header().Set("X-Total-Count", strconv.FormatInt(total, 10))
	send(w, 200, result)
}
func (s *Server) loadClaim(w http.ResponseWriter, r *http.Request) (Claim, bool) {
	var claim Claim
	err := s.DB.WithContext(r.Context()).Scopes(s.claimScope(r.Context())).
		Preload("Reviews", func(db *gorm.DB) *gorm.DB { return db.Order("id") }).
		Preload("Files", func(db *gorm.DB) *gorm.DB { return db.Order("created_at, id") }).
		First(&claim, "id = ?", r.PathValue("id")).Error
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
		Decision       string  `json:"decision"`
		Note           string  `json:"note"`
		RelatedClaimID *string `json:"related_claim_id,omitempty"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	input.Note = strings.TrimSpace(input.Note)
	validDecision := input.Decision == "needs_review" || input.Decision == "reviewed" || input.Decision == "acknowledged_resubmission"
	if !validDecision || utf8.RuneCountInString(input.Note) < 3 || utf8.RuneCountInString(input.Note) > 4000 {
		fail(w, 422, "Select a supported decision and write a note of 3-4000 characters.")
		return
	}
	claim, ok := s.loadClaim(w, r)
	if !ok {
		return
	}
	var relatedID *string
	if input.RelatedClaimID != nil {
		trimmed := strings.TrimSpace(*input.RelatedClaimID)
		if trimmed != "" {
			if trimmed == claim.ID {
				fail(w, 422, "Related claim cannot reference the same claim.")
				return
			}
			var count int64
			if err := s.DB.WithContext(r.Context()).Model(&Claim{}).Scopes(s.claimScope(r.Context())).Where("id = ?", trimmed).Count(&count).Error; err != nil {
				fail(w, 500, "Could not validate the related claim.")
				return
			}
			if count == 0 {
				fail(w, 422, "Related claim not found.")
				return
			}
			relatedID = &trimmed
		}
	}
	review := Review{ClaimID: claim.ID, CreatedAt: time.Now().UTC(), Decision: input.Decision, Note: input.Note, RelatedClaimID: relatedID}
	if user, ok := auth.UserFromContext(r.Context()); ok {
		uid := user.ID
		uname := user.Name
		review.ReviewerID = &uid
		review.ReviewerName = &uname
	}
	if err := s.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if err := lockClaimCollection(tx, false); err != nil {
			return err
		}
		var current Claim
		if err := tx.Scopes(s.claimScope(r.Context())).First(&current, "id = ?", claim.ID).Error; err != nil {
			return err
		}
		return tx.Create(&review).Error
	}); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			fail(w, 404, "Claim not found.")
			return
		}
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
	if input.ClaimID != nil && *input.ClaimID != "" {
		r.SetPathValue("id", *input.ClaimID)
		claim, ok := s.loadClaim(w, r)
		if !ok {
			return
		}
		docs = claim.Documents
	}
	chunks, err := loadCandidateChunks(r.Context(), s.DB, input.Question)
	if err != nil {
		fail(w, 500, "Could not load references.")
		return
	}
	s.forward(w, r, "/internal/chat", map[string]any{"question": input.Question, "documents": docs, "chunks": chunks})
}
