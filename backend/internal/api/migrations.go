package api

import (
	"fmt"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type SchemaMigration struct {
	Version   string    `gorm:"primaryKey;size:64"`
	AppliedAt time.Time `gorm:"not null"`
}

type sqlMigration struct {
	version string
	run     func(tx *gorm.DB) error
}

var migrations = []sqlMigration{
	{
		version: "001_claim_lookup_keys_fk",
		run: func(tx *gorm.DB) error {
			stmts := []string{
				`DO $$ BEGIN
					IF NOT EXISTS (
						SELECT 1 FROM pg_constraint WHERE conname = 'fk_claim_lookup_keys_claim'
					) THEN
						ALTER TABLE claim_lookup_keys
						ADD CONSTRAINT fk_claim_lookup_keys_claim
						FOREIGN KEY (claim_id) REFERENCES claims(id) ON DELETE CASCADE;
					END IF;
				END $$;`,
				`CREATE INDEX IF NOT EXISTS idx_claim_lookup_kind_key ON claim_lookup_keys (kind, key);`,
			}
			for _, stmt := range stmts {
				if err := tx.Exec(stmt).Error; err != nil {
					return err
				}
			}
			return nil
		},
	},
	{
		version: "002_reference_chunks_fts",
		run: func(tx *gorm.DB) error {
			stmts := []string{
				`ALTER TABLE reference_chunks
				 ADD COLUMN IF NOT EXISTS search_vector tsvector
				 GENERATED ALWAYS AS (to_tsvector('simple', coalesce(text, ''))) STORED;`,
				`CREATE INDEX IF NOT EXISTS idx_reference_chunks_search
				 ON reference_chunks USING GIN (search_vector);`,
			}
			for _, stmt := range stmts {
				if err := tx.Exec(stmt).Error; err != nil {
					return err
				}
			}
			return nil
		},
	},
	{
		version: "003_backfill_claim_lookup_keys",
		run: func(tx *gorm.DB) error {
			var existing []HistoryEntry
			if err := tx.Model(&Claim{}).Select("id, title, documents").Find(&existing).Error; err != nil {
				return err
			}
			for _, entry := range existing {
				keys := extractLookupKeys(entry.ID, entry.Documents)
				if len(keys) == 0 {
					continue
				}
				if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&keys).Error; err != nil {
					return err
				}
			}
			return nil
		},
	},
	{
		version: "004_reference_file_public_ids",
		run: func(tx *gorm.DB) error {
			if err := lockKnowledgeCollection(tx, true); err != nil {
				return err
			}
			var files []ReferenceFile
			if err := tx.Where("public_id IS NULL OR public_id = ''").Find(&files).Error; err != nil {
				return err
			}
			for _, file := range files {
				id, err := newHexID()
				if err != nil {
					return err
				}
				if err := tx.Model(&ReferenceFile{}).Where("filename = ?", file.Filename).Update("public_id", id).Error; err != nil {
					return err
				}
			}
			return nil
		},
	},
}

func applyMigrations(db *gorm.DB) error {
	if err := db.AutoMigrate(&SchemaMigration{}); err != nil {
		return err
	}
	for _, m := range migrations {
		var count int64
		if err := db.Model(&SchemaMigration{}).Where("version = ?", m.version).Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			continue
		}
		if err := db.Transaction(func(tx *gorm.DB) error {
			if err := m.run(tx); err != nil {
				return fmt.Errorf("migration %s: %w", m.version, err)
			}
			return tx.Create(&SchemaMigration{Version: m.version, AppliedAt: time.Now().UTC()}).Error
		}); err != nil {
			return err
		}
	}
	return nil
}
