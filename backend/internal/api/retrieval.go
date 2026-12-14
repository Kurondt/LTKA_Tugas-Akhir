package api

import (
	"context"
	"strings"
	"unicode"

	"gorm.io/gorm"
)

const (
	maxHistoryCandidates  = 200
	fallbackHistoryLimit  = 50
	maxChunkCandidates    = 60
	maxFTSQueryTerms      = 64
	lookupInvoiceProvider = "invoice_provider"
	lookupParticipantDate = "participant_date"
	lookupDiagProvCurr    = "diagnosis_provider_currency"
)

type ClaimLookupKey struct {
	ClaimID string `gorm:"primaryKey;size:32"`
	Kind    string `gorm:"primaryKey;size:32;index:idx_claim_lookup_kind_key,priority:1"`
	Key     string `gorm:"primaryKey;size:512;index:idx_claim_lookup_kind_key,priority:2"`
}

var retrievalStopwords = map[string]struct{}{
	"the": {}, "and": {}, "of": {}, "in": {}, "to": {}, "from": {}, "with": {}, "for": {}, "or": {},
	"this": {}, "that": {}, "is": {}, "a": {}, "an": {}, "within": {}, "what": {}, "how": {},
	"are": {}, "was": {}, "were": {}, "should": {}, "does": {}, "do": {}, "have": {}, "has": {},
	"yang": {}, "dan": {}, "di": {}, "ke": {}, "dari": {}, "dengan": {}, "pada": {}, "untuk": {},
	"atau": {}, "ini": {}, "itu": {}, "adalah": {}, "dalam": {}, "sebuah": {}, "saya": {},
	"apa": {}, "bagaimana": {}, "apakah": {},
}

func normalizeLookup(value string) string {
	var b strings.Builder
	b.Grow(len(value))
	for _, r := range strings.ToLower(value) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func truncateKey(value string) string {
	if len(value) <= 512 {
		return value
	}
	return value[:512]
}

func extractLookupKeys(claimID string, docs []Document) []ClaimLookupKey {
	type pair struct{ kind, key string }
	seen := make(map[pair]struct{})
	var keys []ClaimLookupKey
	add := func(kind, key string) {
		key = truncateKey(key)
		p := pair{kind, key}
		if _, ok := seen[p]; ok {
			return
		}
		seen[p] = struct{}{}
		keys = append(keys, ClaimLookupKey{ClaimID: claimID, Kind: kind, Key: key})
	}

	var canonicalDiag, canonicalProv, canonicalCurr string
	for _, d := range docs {
		inv := normalizeLookup(deref(d.InvoiceNumber))
		prov := normalizeLookup(deref(d.Provider))
		pid := normalizeLookup(deref(d.ParticipantID))
		svcDate := strings.TrimSpace(deref(d.ServiceDate))
		diag := normalizeLookup(deref(d.Diagnosis))
		curr := strings.ToUpper(strings.TrimSpace(d.Currency))
		if curr == "" {
			curr = "IDR"
		}

		if canonicalDiag == "" && diag != "" {
			canonicalDiag = diag
		}
		if canonicalProv == "" && prov != "" {
			canonicalProv = prov
		}
		if canonicalCurr == "" && curr != "" {
			canonicalCurr = curr
		}

		if inv != "" && prov != "" {
			add(lookupInvoiceProvider, inv+"|"+prov)
		}
		if pid != "" && svcDate != "" {
			add(lookupParticipantDate, pid+"|"+svcDate)
		}
		if diag != "" && prov != "" {
			add(lookupDiagProvCurr, diag+"|"+prov+"|"+curr)
		}
	}
	// Include canonical projection across documents so multi-doc claims match amount_outlier peers.
	if canonicalDiag != "" && canonicalProv != "" {
		add(lookupDiagProvCurr, canonicalDiag+"|"+canonicalProv+"|"+canonicalCurr)
	}
	return keys
}

func loadCandidateHistory(ctx context.Context, db *gorm.DB, docs []Document, scopes ...func(*gorm.DB) *gorm.DB) ([]HistoryEntry, error) {
	keys := extractLookupKeys("", docs)
	history := []HistoryEntry{}
	if len(keys) == 0 {
		// Minimal/unextracted claim fallback: bound history to recent entries instead of full-table load.
		sub := db.WithContext(ctx).Model(&Claim{}).Scopes(scopes...).Select("id").Order("created_at DESC, id DESC").Limit(fallbackHistoryLimit)
		if err := db.WithContext(ctx).Model(&Claim{}).
			Select("id, title, documents").
			Where("id IN (?)", sub).
			Order("created_at ASC, id ASC").
			Find(&history).Error; err != nil {
			return nil, err
		}
		return history, nil
	}

	var conditions []string
	var args []any
	for _, k := range keys {
		conditions = append(conditions, "(kind = ? AND key = ?)")
		args = append(args, k.Kind, k.Key)
	}
	matchingIDs := db.WithContext(ctx).Model(&ClaimLookupKey{}).
		Select("DISTINCT claim_id").
		Where(strings.Join(conditions, " OR "), args...)

	boundedIDs := db.WithContext(ctx).Model(&Claim{}).Scopes(scopes...).
		Select("id").
		Where("id IN (?)", matchingIDs).
		Order("created_at DESC, id DESC").
		Limit(maxHistoryCandidates)

	if err := db.WithContext(ctx).Model(&Claim{}).
		Select("id, title, documents").
		Where("id IN (?)", boundedIDs).
		Order("created_at ASC, id ASC").
		Find(&history).Error; err != nil {
		return nil, err
	}
	return history, nil
}

func tokenizeQuery(text string) []string {
	var tokens []string
	seen := make(map[string]struct{})
	var cur strings.Builder
	flush := func() {
		if cur.Len() == 0 {
			return
		}
		tok := cur.String()
		cur.Reset()
		if len([]rune(tok)) <= 1 {
			return
		}
		if _, stop := retrievalStopwords[tok]; stop {
			return
		}
		if _, dup := seen[tok]; dup {
			return
		}
		seen[tok] = struct{}{}
		tokens = append(tokens, tok)
	}
	for _, r := range strings.ToLower(text) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' {
			cur.WriteRune(r)
		} else {
			flush()
		}
	}
	flush()
	if len(tokens) > maxFTSQueryTerms {
		return tokens[:maxFTSQueryTerms]
	}
	return tokens
}

func buildClaimReferenceQuery(docs []Document) string {
	var parts []string
	for _, d := range docs {
		if d.Diagnosis != nil && strings.TrimSpace(*d.Diagnosis) != "" {
			parts = append(parts, *d.Diagnosis)
		}
		if d.Procedure != nil && strings.TrimSpace(*d.Procedure) != "" {
			parts = append(parts, *d.Procedure)
		}
	}
	return strings.Join(parts, " ")
}

func loadClaimCandidateChunks(ctx context.Context, db *gorm.DB, documents []Document) ([]ReferenceChunk, error) {
	queries := map[string]bool{}
	groups := [][]ReferenceChunk{}
	for _, document := range documents {
		query := buildClaimReferenceQuery([]Document{document})
		if query == "" || queries[query] {
			continue
		}
		queries[query] = true
		chunks, err := loadCandidateChunks(ctx, db, query)
		if err != nil {
			return nil, err
		}
		groups = append(groups, chunks)
	}
	selected := []ReferenceChunk{}
	seen := map[string]bool{}
	for rank := 0; rank < maxChunkCandidates && len(selected) < maxChunkCandidates; rank++ {
		for _, group := range groups {
			if rank < len(group) && !seen[group[rank].ID] && len(selected) < maxChunkCandidates {
				selected = append(selected, group[rank])
				seen[group[rank].ID] = true
			}
		}
	}
	return selected, nil
}

func loadCandidateChunks(ctx context.Context, db *gorm.DB, query string) ([]ReferenceChunk, error) {
	tokens := tokenizeQuery(query)
	if len(tokens) == 0 {
		return []ReferenceChunk{}, nil
	}
	tsTerms := make([]string, len(tokens))
	for i, tok := range tokens {
		tsTerms[i] = "'" + strings.ReplaceAll(tok, "'", "") + "'"
	}
	tsQuery := strings.Join(tsTerms, " | ")

	chunks := []ReferenceChunk{}
	if err := db.WithContext(ctx).Model(&ReferenceChunk{}).
		Select("id, filename, page, text").
		Where("search_vector @@ to_tsquery('simple', ?)", tsQuery).
		Order(gorm.Expr("ts_rank_cd(search_vector, to_tsquery('simple', ?)) DESC, id ASC", tsQuery)).
		Limit(maxChunkCandidates).
		Find(&chunks).Error; err != nil {
		return nil, err
	}
	return chunks, nil
}
