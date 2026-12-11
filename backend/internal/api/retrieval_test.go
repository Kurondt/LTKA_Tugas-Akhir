package api

import (
	"encoding/json"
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
			Documents:    payload.Claim.Documents,
			Findings:     []Finding{},
			Warnings:     []string{},
			References:   payload.Chunks,
			RiskScore:    0,
			Priority:     "low",
			AIStatus:     "completed",
			AnalysisMode: "ai",
			Disclaimer:   "Heuristic priority.",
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

	handler := NewServer(db, NewWorker(worker.URL), "").Handler()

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

	// Only Prior Matching Claim should be forwarded in history; Prior Unrelated Claim must be excluded.
	if len(lastHistory) != 1 || lastHistory[0].Title != "Prior Matching Claim" {
		t.Fatalf("expected only Prior Matching Claim in candidate history, got %+v", lastHistory)
	}

	// Only ref-pneumonia should be forwarded in candidate chunks; ref-dental must be excluded.
	if len(lastChunks) != 1 || lastChunks[0].ID != "ref-pneumonia" {
		t.Fatalf("expected only ref-pneumonia in candidate chunks, got %+v", lastChunks)
	}
}
