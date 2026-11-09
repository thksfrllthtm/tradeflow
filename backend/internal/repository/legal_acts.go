package repository

// Локальная база нормативных актов «Документов для ввоза» (миграция 000058): акты реестра, редакции с текстом,
// строки перечней.

import (
	"context"
	"database/sql/driver"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type LegalAct struct {
	ID               int64      `gorm:"primaryKey"`
	RegistryID       string     `gorm:"column:registry_id"`
	AdiletCode       string     `gorm:"column:adilet_code"`
	Role             string     `gorm:"column:role"`
	Kind             string     `gorm:"column:kind"`
	ActGroup         string     `gorm:"column:act_group"`
	Scope            string     `gorm:"column:scope"`
	Title            string     `gorm:"column:title"`
	OfficialName     string     `gorm:"column:official_name"`
	MeasureType      string     `gorm:"column:measure_type"`
	Issuer           string     `gorm:"column:issuer"`
	ValidFrom        *time.Time `gorm:"column:valid_from;type:date"`
	ValidTo          *time.Time `gorm:"column:valid_to;type:date"`
	ValidToEstimated bool       `gorm:"column:valid_to_estimated"`
	ActiveRevisionID *int64     `gorm:"column:active_revision_id"`
	// ParseOptions — как разбирать перечень (из реестра): measure_type, parse_from/parse_to, text_codes, сроки.
	ParseOptions JSON `gorm:"column:parse_options;type:jsonb"`
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

func (LegalAct) TableName() string { return "legal_acts" }

type LegalActRevision struct {
	ID           int64      `gorm:"primaryKey"`
	ActID        int64      `gorm:"column:act_id"`
	RevisionDate *time.Time `gorm:"column:revision_date;type:date"`
	Source       string     `gorm:"column:source"`
	SourceURL    string     `gorm:"column:source_url"`
	SHA256       string     `gorm:"column:sha256"`
	Content      string     `gorm:"column:content"`
	FetchedAt    time.Time  `gorm:"column:fetched_at"`
	Status       string     `gorm:"column:status"`
	ApprovedBy   *int64     `gorm:"column:approved_by"`
	ApprovedAt   *time.Time `gorm:"column:approved_at"`
	ParseReport  JSON       `gorm:"column:parse_report;type:jsonb"`
	APIProblem   string     `gorm:"column:api_problem"`
	// Diff — сравнение с действующей редакцией; Attention — почему проверить особенно внимательно.
	Diff      JSON   `gorm:"column:diff;type:jsonb"`
	Attention string `gorm:"column:attention"`
}

func (LegalActRevision) TableName() string { return "legal_act_revisions" }

type MeasureItem struct {
	ID               int64      `gorm:"primaryKey"`
	RevisionID       int64      `gorm:"column:revision_id"`
	CodePrefix       string     `gorm:"column:code_prefix"`
	IsPartial        bool       `gorm:"column:is_partial"`
	IsExclusion      bool       `gorm:"column:is_exclusion"`
	ItemText         string     `gorm:"column:item_text"`
	DocText          string     `gorm:"column:doc_text"`
	RequiredDoc      string     `gorm:"column:required_doc"`
	SectionRef       string     `gorm:"column:section_ref"`
	SourceQuote      string     `gorm:"column:source_quote"`
	ValidFrom        *time.Time `gorm:"column:valid_from;type:date"`
	ValidTo          *time.Time `gorm:"column:valid_to;type:date"`
	ValidToEstimated bool       `gorm:"column:valid_to_estimated"`
	NeedsReview      bool       `gorm:"column:needs_review"`
	ReviewNote       string     `gorm:"column:review_note"`
	// SuggestedCodes — новые коды для кода прошлой редакции (справочник соответствия ЕЭК); SuggestionStatus —
	// proposed (предложено программой), approved (подтвердил администратор), rejected.
	SuggestedCodes   TextArray `gorm:"column:suggested_codes;type:text[]"`
	SuggestionSource string    `gorm:"column:suggestion_source"`
	SuggestionStatus string    `gorm:"column:suggestion_status"`
}

func (MeasureItem) TableName() string { return "measure_items" }

// SaveLegalAct — акт по записи реестра и коду adilet: новый или с обновлёнными сведениями из реестра; active_revision_id не
// трогается. Возвращает id.
func (r *Repository) SaveLegalAct(ctx context.Context, act LegalAct) (int64, error) {
	now := time.Now().UTC()
	act.CreatedAt, act.UpdatedAt = now, now
	err := r.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "registry_id"}, {Name: "adilet_code"}},
		DoUpdates: clause.AssignmentColumns([]string{"registry_id", "role", "kind", "act_group", "scope", "title", "official_name",
			"measure_type", "issuer", "valid_from", "valid_to", "valid_to_estimated", "parse_options", "updated_at"}),
	}).Omit("ActiveRevisionID").Create(&act).Error
	if err != nil {
		return 0, err
	}
	if act.ID == 0 {
		err = r.db.WithContext(ctx).Model(&LegalAct{}).Where("registry_id = ? AND adilet_code = ?", act.RegistryID, act.AdiletCode).Pluck("id", &act.ID).Error
	}
	return act.ID, err
}

// SaveLegalActRevision — редакция со строками перечня. Та же редакция (тот же sha256) уже есть — ничего не
// пишется, created=false; reparse — у неё заменяются строки и parse_report (парсер изменился, текст нет).
// activate — сразу сделать редакцию действующей (только первая загрузка акта, без действующей редакции;
// иначе её одобряет администратор).
func (r *Repository) SaveLegalActRevision(ctx context.Context, revision LegalActRevision, items []MeasureItem, activate, reparse bool) (id int64, created bool, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var existing LegalActRevision
		found := tx.Omit("Content").Where("act_id = ? AND sha256 = ?", revision.ActID, revision.SHA256).Limit(1).Find(&existing)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected > 0 {
			id = existing.ID
			if !reparse {
				return nil
			}
			if err := tx.Where("revision_id = ?", id).Delete(&MeasureItem{}).Error; err != nil {
				return err
			}
			if err := tx.Model(&LegalActRevision{}).Where("id = ?", id).Update("parse_report", revision.ParseReport).Error; err != nil {
				return err
			}
			for index := range items {
				items[index].RevisionID = id
			}
			if len(items) > 0 {
				return tx.CreateInBatches(&items, 500).Error
			}
			return nil
		}
		var act LegalAct
		if err := tx.Where("id = ?", revision.ActID).First(&act).Error; err != nil {
			return err
		}
		activate = activate && act.ActiveRevisionID == nil
		revision.Status = "pending"
		if activate {
			now := time.Now().UTC()
			revision.Status, revision.ApprovedAt = "approved", &now
		}
		if revision.FetchedAt.IsZero() {
			revision.FetchedAt = time.Now().UTC()
		}
		if err := tx.Create(&revision).Error; err != nil {
			return err
		}
		for index := range items {
			items[index].RevisionID = revision.ID
		}
		if len(items) > 0 {
			if err := tx.CreateInBatches(&items, 500).Error; err != nil {
				return err
			}
		}
		if activate {
			if err := tx.Model(&LegalAct{}).Where("id = ?", act.ID).Update("active_revision_id", revision.ID).Error; err != nil {
				return err
			}
		}
		id, created = revision.ID, true
		return nil
	})
	return id, created, err
}

// LatestLegalActRevision — последняя скачанная редакция акта; ErrNotFound — редакций нет.
func (r *Repository) LatestLegalActRevision(ctx context.Context, actID int64) (LegalActRevision, error) {
	var revision LegalActRevision
	err := r.db.WithContext(ctx).Omit("Content").Where("act_id = ?", actID).Order("fetched_at DESC, id DESC").First(&revision).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return LegalActRevision{}, ErrNotFound
	}
	return revision, err
}

// NomenclatureCodes — все коды текущей номенклатуры ТН ВЭД (сверка кодов перечней).
func (r *Repository) NomenclatureCodes(ctx context.Context) ([]string, error) {
	var codes []string
	return codes, r.db.WithContext(ctx).Table("tnved_nomenclature").Order("code").Pluck("code", &codes).Error
}

// LocalMeasure — строка перечня действующей редакции с её актом.
type LocalMeasure struct {
	MeasureItem
	RegistryID   string `gorm:"column:registry_id"`
	AdiletCode   string `gorm:"column:adilet_code"`
	ActTitle     string `gorm:"column:act_title"`
	OfficialName string `gorm:"column:official_name"`
	MeasureType  string `gorm:"column:measure_type"`
}

// LocalMeasures — строки действующих редакций перечней (kind=list, scope=import), у которых code_prefix — одно
// из начал кода, а при неполном коде (deeper короче 10 знаков) — ещё и строки глубже него.
func (r *Repository) LocalMeasures(ctx context.Context, prefixes []string, deeper string) ([]LocalMeasure, error) {
	var rows []LocalMeasure
	query := r.db.WithContext(ctx).Table("measure_items AS m").
		Select("m.*, a.registry_id, a.adilet_code, a.title AS act_title, a.official_name, a.measure_type").
		Joins("JOIN legal_acts AS a ON a.active_revision_id = m.revision_id").
		Where("a.kind = 'list' AND a.scope = 'import'")
	// Строка с кодом прошлой редакции находится и по предложенному новому коду (кроме отклонённых).
	suggested := "(m.suggestion_status <> 'rejected' AND EXISTS (SELECT 1 FROM unnest(m.suggested_codes) AS s WHERE s IN ?"
	if deeper != "" && len(deeper) < 10 {
		query = query.Where("(m.code_prefix IN ? OR m.code_prefix LIKE ? OR "+suggested+" OR s LIKE ?)))", prefixes, deeper+"%", prefixes, deeper+"%")
	} else {
		query = query.Where("(m.code_prefix IN ? OR "+suggested+")))", prefixes, prefixes)
	}
	return rows, query.Order("a.registry_id, m.id").Scan(&rows).Error
}

// LegalActRevisionContent — текст редакции (HTML).
func (r *Repository) LegalActRevisionContent(ctx context.Context, revisionID int64) (string, error) {
	var content string
	err := r.db.WithContext(ctx).Model(&LegalActRevision{}).Where("id = ?", revisionID).Pluck("content", &content).Error
	return content, err
}

// TextArray — колонка TEXT[] из простых значений без запятых, кавычек и пробелов (коды ТН ВЭД).
type TextArray []string

func (a TextArray) Value() (driver.Value, error) { return "{" + strings.Join(a, ",") + "}", nil }

func (a *TextArray) Scan(value any) error {
	var text string
	switch typed := value.(type) {
	case nil:
		*a = nil
		return nil
	case string:
		text = typed
	case []byte:
		text = string(typed)
	default:
		return fmt.Errorf("TextArray: %T", value)
	}
	text = strings.Trim(text, "{}")
	if text == "" {
		*a = TextArray{}
		return nil
	}
	*a = strings.Split(text, ",")
	return nil
}

// LegalActContentByCode — текст действующей редакции акта по коду adilet ("" — акта или редакции нет).
func (r *Repository) LegalActContentByCode(ctx context.Context, adiletCode string) (string, error) {
	var content []string
	err := r.db.WithContext(ctx).Table("legal_act_revisions AS r").Select("r.content").
		Joins("JOIN legal_acts AS a ON a.active_revision_id = r.id").Where("a.adilet_code = ?", adiletCode).Limit(1).Pluck("r.content", &content).Error
	if err != nil || len(content) == 0 {
		return "", err
	}
	return content[0], nil
}
