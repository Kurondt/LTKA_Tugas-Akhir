package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func strPtr(s string) *string { return &s }

func TestPostgresCandidateHistoryAndFTSPreFiltering(t *testing.T) {
	db := testDB(t)
	// Ensure Migrate is idempotent.
	if err := Migrate(db); err != nil {
		t.Fatalf("second Migrate failed: %v", err)
	}

	var lastHistory []HistoryEntry
	var lastChunks []ReferenceChunk
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Claim   ClaimRequest     `json:"claim"`
			History []HistoryEntry   `json:"history"`
			Chunks  []ReferenceChunk `json:"chunks"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		lastHistory = payload.History
		lastChunks = payload.Chunks
		send(w, 200, Report{
			ClinicalReview: json.RawMessage(`{"status":"no_supported_findings","assessments":[]}`),
			Verification:   map[string]string{"identity": "insufficient_evidence"},
			Documents:      payload.Claim.Documents,
			Findings:       []Finding{},
			Warnings:       []string{},
			References:     payload.Chunks,
			RiskScore:      0,
			Priority:       "low",
			AIStatus:       "completed",
			AnalysisMode:   "ai",
			Disclaimer:     "Heuristic priority.",
		})
	}))
	defer worker.Close()

	// Seed 2 reference chunks: one relevant to pneumonia/CT-scan, one completely unrelated (dental).
	refs := []ReferenceChunk{
		{ID: "ref-pneumonia", Filename: "cap_guideline.pdf", Page: 14, Text: "Routine thoracic CT scan is not recommended for uncomplicated community acquired pneumonia."},
		{ID: "ref-dental", Filename: "dental_policy.pdf", Page: 2, Text: "Orthodontic braces require prior authorization for pediatric dental claims."},
	}
	if err := db.Create(&refs).Error; err != nil {
		t.Fatal(err)
	}

	handler := NewServer(db, NewWorker(worker.URL)).Handler()

	// Create 2 prior claims: one matching invoice/provider, one completely unrelated.
	priorMatching := map[string]any{
		"title": "Prior Matching Claim",
		"documents": []Document{{
			Filename:      "receipt.txt",
			DocumentType:  "receipt",
			ParticipantID: strPtr("BPJS-001"),
			InvoiceNumber: strPtr("INV-2026-99"),
			Provider:      strPtr("RS Harapan Bunda"),
			ServiceDate:   strPtr("2026-03-01"),
			Diagnosis:     strPtr("J18.9 Pneumonia"),
			Procedure:     strPtr("Chest X-Ray"),
			Currency:      "IDR",
		}},
	}
	priorUnrelated := map[string]any{
		"title": "Prior Unrelated Claim",
		"documents": []Document{{
			Filename:      "dental.txt",
			DocumentType:  "receipt",
			ParticipantID: strPtr("BPJS-999"),
			InvoiceNumber: strPtr("INV-9999-01"),
			Provider:      strPtr("Klinik Gigi Sentosa"),
			ServiceDate:   strPtr("2026-01-15"),
			Diagnosis:     strPtr("K02.1 Dental Caries"),
			Procedure:     strPtr("Tooth Filling"),
			Currency:      "IDR",
		}},
	}
	for _, input := range []map[string]any{priorMatching, priorUnrelated} {
		code, raw := request(t, handler, "POST", "/api/claims", input)
		if code != 201 {
			t.Fatalf("seed claim: %d %s", code, raw)
		}
	}

	// Submit a new claim with matching normalized invoice/provider and pneumonia diagnosis.
	incoming := map[string]any{
		"title": "New Pneumonia Claim",
		"documents": []Document{{
			Filename:      "claim.txt",
			DocumentType:  "claim_form",
			ParticipantID: strPtr("BPJS-777"),
			InvoiceNumber: strPtr("inv/2026/99"), // normalized matches INV-2026-99
			Provider:      strPtr("rs harapan bunda"),
			ServiceDate:   strPtr("2026-03-05"),
			Diagnosis:     strPtr("Community acquired pneumonia"),
			Procedure:     strPtr("Thoracic CT scan"),
			Currency:      "IDR",
		}},
	}
	code, raw := request(t, handler, "POST", "/api/claims", incoming)
	if code != 201 {
		t.Fatalf("analyze incoming: %d %s", code, raw)
	}

	var saved Claim
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	_, persisted := request(t, handler, "GET", "/api/claims/"+saved.ID, nil)
	var restored Claim
	if err := json.Unmarshal(persisted, &restored); err != nil {
		t.Fatal(err)
	}
	var clinical map[string]any
	if err := json.Unmarshal(restored.ClinicalReview, &clinical); err != nil {
		t.Fatal(err)
	}
	if clinical["status"] != "no_supported_findings" || restored.Verification["identity"] != "insufficient_evidence" {
		t.Fatal("Clinical evidence and verification status were not persisted")
	}

	// Only Prior Matching Claim should be forwarded in history; Prior Unrelated Claim must be excluded.
	if len(lastHistory) != 1 || lastHistory[0].Title != "Prior Matching Claim" {
		t.Fatalf("expected only Prior Matching Claim in candidate history, got %+v", lastHistory)
	}

	// Only ref-pneumonia should be forwarded in candidate chunks; ref-dental must be excluded.
	if len(lastChunks) != 1 || lastChunks[0].ID != "ref-pneumonia" {
		t.Fatalf("expected only ref-pneumonia in candidate chunks, got %+v", lastChunks)
	}
}

func TestClaimRetrievalBalancesDifferentClinicalDocuments(t *testing.T) {
	db := testDB(t)
	refs := []ReferenceChunk{}
	for i := 0; i < 80; i++ {
		refs = append(refs, ReferenceChunk{ID: fmt.Sprintf("anemia-%03d", i), Filename: "anemia.pdf", Page: i + 1, Text: "Anemia blood count coverage and diagnostic policy."})
	}
	refs = append(refs, ReferenceChunk{ID: "hypertension", Filename: "hypertension.pdf", Page: 1, Text: "Hypertension blood pressure monitoring coverage."})
	if err := db.Create(&refs).Error; err != nil {
		t.Fatal(err)
	}
	chunks, err := loadClaimCandidateChunks(context.Background(), db, []Document{{Diagnosis: strPtr("Anemia"), Procedure: strPtr("Blood count")}, {Diagnosis: strPtr("Hypertension"), Procedure: strPtr("Monitoring")}})
	if err != nil {
		t.Fatal(err)
	}
	if len(chunks) > maxChunkCandidates {
		t.Fatal("Candidate context exceeded budget")
	}
	found := false
	for _, chunk := range chunks {
		if chunk.ID == "hypertension" {
			found = true
		}
	}
	if !found {
		t.Fatal("The second clinical document lost its reference to the first document's candidates")
	}
}
