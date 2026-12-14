package api

import (
	"bytes"
	"encoding/json"
	"time"
)

type Document struct {
	Filename         string    `json:"filename"`
	DocumentType     string    `json:"document_type"`
	PatientName      *string   `json:"patient_name"`
	ParticipantID    *string   `json:"participant_id"`
	InvoiceNumber    *string   `json:"invoice_number"`
	Provider         *string   `json:"provider"`
	ServiceDate      *string   `json:"service_date"`
	RegistrationDate *string   `json:"registration_date"`
	Diagnosis        *string   `json:"diagnosis"`
	Procedure        *string   `json:"procedure"`
	TotalAmount      *float64  `json:"total_amount"`
	Currency         string    `json:"currency"`
	ItemAmounts      []float64 `json:"item_amounts"`
	RawText          string    `json:"raw_text"`
}

func (d *Document) UnmarshalJSON(raw []byte) error {
	type fields Document
	value := fields{DocumentType: "other", Currency: "IDR", ItemAmounts: []float64{}}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&value); err != nil {
		return err
	}
	*d = Document(value)
	return nil
}

type Evidence struct {
	Source string `json:"source"`
	Quote  string `json:"quote"`
}
type Finding struct {
	Code        string     `json:"code"`
	Category    string     `json:"category"`
	Severity    string     `json:"severity"`
	Title       string     `json:"title"`
	Explanation string     `json:"explanation"`
	Evidence    []Evidence `json:"evidence"`
	Origin      string     `json:"origin"`
}
type ReferenceChunk struct {
	ID       string  `json:"id" gorm:"primaryKey;size:20"`
	Filename string  `json:"filename" gorm:"not null;index"`
	Page     int     `json:"page" gorm:"not null"`
	Text     string  `json:"text" gorm:"not null"`
	Score    float64 `json:"score,omitempty" gorm:"-"`
}

type ReferenceFile struct {
	Filename   string    `json:"filename" gorm:"primaryKey;size:200"`
	PublicID   string    `json:"id" gorm:"size:32;uniqueIndex"`
	StorageKey string    `json:"-" gorm:"not null;size:512"`
	SizeBytes  int64     `json:"size_bytes" gorm:"not null"`
	SHA256     string    `json:"sha256" gorm:"not null;size:64"`
	CreatedAt  time.Time `json:"created_at" gorm:"not null"`
}
type Report struct {
	ClinicalReview json.RawMessage   `json:"clinical_review,omitempty" gorm:"type:jsonb"`
	Verification   map[string]string `json:"verification,omitempty" gorm:"serializer:json;type:jsonb"`
	Documents      []Document        `json:"documents" gorm:"serializer:json;type:jsonb;not null"`
	Findings       []Finding         `json:"findings" gorm:"serializer:json;type:jsonb;not null"`
	RiskScore      int               `json:"risk_score" gorm:"not null"`
	Priority       string            `json:"priority" gorm:"not null;size:10;index"`
	Warnings       []string          `json:"warnings" gorm:"serializer:json;type:jsonb;not null"`
	AIStatus       string            `json:"ai_status" gorm:"not null;size:32"`
	References     []ReferenceChunk  `json:"references" gorm:"serializer:json;type:jsonb;not null"`
	AnalysisMode   string            `json:"analysis_mode" gorm:"not null;size:10"`
	Model          *string           `json:"model"`
	Disclaimer     string            `json:"disclaimer" gorm:"not null"`
}
type Claim struct {
	ID        string    `json:"id" gorm:"primaryKey;size:32"`
	OwnerID   *string   `json:"-" gorm:"size:32;index"`
	CreatedAt time.Time `json:"created_at" gorm:"not null;index"`
	Title     string    `json:"title" gorm:"not null;size:200"`
	Report    `gorm:"embedded"`
	Reviews   []Review    `json:"reviews,omitempty" gorm:"foreignKey:ClaimID;constraint:OnDelete:RESTRICT"`
	Files     []ClaimFile `json:"files,omitempty" gorm:"foreignKey:ClaimID;constraint:OnDelete:CASCADE"`
}
type ClaimFile struct {
	ID          string    `json:"id" gorm:"primaryKey;size:32"`
	OwnerID     *string   `json:"-" gorm:"size:32;index"`
	UploadID    string    `json:"upload_id,omitempty" gorm:"not null;size:32;index"`
	ClaimID     *string   `json:"claim_id,omitempty" gorm:"size:32;index"`
	Filename    string    `json:"filename" gorm:"not null;size:200"`
	StorageKey  string    `json:"-" gorm:"not null;size:512"`
	ContentType string    `json:"content_type" gorm:"not null;size:128"`
	SizeBytes   int64     `json:"size_bytes" gorm:"not null"`
	SHA256      string    `json:"sha256" gorm:"not null;size:64"`
	CreatedAt   time.Time `json:"created_at" gorm:"not null"`
}
type Review struct {
	ID             uint64    `json:"id" gorm:"primaryKey"`
	ClaimID        string    `json:"claim_id" gorm:"not null;size:32;index"`
	CreatedAt      time.Time `json:"created_at" gorm:"not null"`
	Decision       string    `json:"decision" gorm:"not null;size:32"`
	Note           string    `json:"note" gorm:"not null"`
	RelatedClaimID *string   `json:"related_claim_id,omitempty" gorm:"size:32;index"`
	ReviewerID     *string   `json:"reviewer_id,omitempty" gorm:"size:32;index"`
	ReviewerName   *string   `json:"reviewer_name,omitempty" gorm:"size:200"`
}
type ReviewSummary struct {
	ID             uint64    `json:"id"`
	CreatedAt      time.Time `json:"created_at"`
	Decision       string    `json:"decision"`
	Note           string    `json:"note"`
	RelatedClaimID *string   `json:"related_claim_id,omitempty"`
	ReviewerName   *string   `json:"reviewer_name,omitempty"`
}
type ClaimSummary struct {
	ID           string         `json:"id"`
	CreatedAt    time.Time      `json:"created_at"`
	Title        string         `json:"title"`
	RiskScore    int            `json:"risk_score"`
	Priority     string         `json:"priority"`
	AIStatus     string         `json:"ai_status"`
	Findings     []Finding      `json:"findings" gorm:"serializer:json;type:jsonb"`
	LatestReview *ReviewSummary `json:"latest_review" gorm:"-"`
}
type ClaimRequest struct {
	Title     string     `json:"title"`
	Documents []Document `json:"documents"`
	UseAI     *bool      `json:"use_ai,omitempty"`
	UploadID  *string    `json:"upload_id,omitempty"`
}
type HistoryEntry struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Documents []Document `json:"documents" gorm:"serializer:json;type:jsonb"`
}
type WorkerHealth struct {
	Status        string  `json:"status"`
	AIConfigured  bool    `json:"ai_configured"`
	Model         *string `json:"model"`
	VisionEnabled bool    `json:"vision_enabled"`
	DemoMode      bool    `json:"demo_mode"`
	AIRequired    bool    `json:"ai_required"`
	Retrieval     string  `json:"retrieval"`
}
