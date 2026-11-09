package repository

// Обновление актов локальной базы (миграция 000063): проверки, редакции на одобрение, предложенные коды.

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
)

// LegalActs — все акты локальной базы (для недельной проверки).
func (r *Repository) LegalActs(ctx context.Context) ([]LegalAct, error) {
	var acts []LegalAct
	return acts, r.db.WithContext(ctx).Order("registry_id, id").Find(&acts).Error
}

// LegalActRevisionByID — редакция без текста; ErrNotFound — нет такой.
func (r *Repository) LegalActRevisionByID(ctx context.Context, id int64) (LegalActRevision, error) {
	var revision LegalActRevision
	err := r.db.WithContext(ctx).Omit("Content").First(&revision, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return revision, ErrNotFound
	}
	return revision, err
}

// RevisionItems — строки перечня редакции.
func (r *Repository) RevisionItems(ctx context.Context, revisionID int64) ([]MeasureItem, error) {
	var items []MeasureItem
	return items, r.db.WithContext(ctx).Where("revision_id = ?", revisionID).Order("id").Find(&items).Error
}

// LegalActRevisionRow — редакция в списке «Изменения актов»: акт, статус, сколько строк.
type LegalActRevisionRow struct {
	ID           int64      `json:"id"`
	ActID        int64      `json:"actId"`
	RegistryID   string     `json:"registryId"`
	AdiletCode   string     `json:"adiletCode"`
	Title        string     `json:"title"`
	OfficialName string     `json:"officialName"`
	RevisionDate *time.Time `json:"revisionDate"`
	Source       string     `json:"source"`
	SourceURL    string     `json:"sourceUrl"`
	Status       string     `json:"status"`
	FetchedAt    time.Time  `json:"fetchedAt"`
	Attention    string     `json:"attention"`
	APIProblem   string     `json:"apiProblem"`
	Items        int        `json:"items"`
	Active       bool       `json:"active"`
}

// LegalActRevisionRows — редакции со статусом (пусто — все), новые первыми.
func (r *Repository) LegalActRevisionRows(ctx context.Context, status string, limit int) ([]LegalActRevisionRow, error) {
	rows := []LegalActRevisionRow{}
	query := r.db.WithContext(ctx).Table("legal_act_revisions AS r").
		Select(`r.id, r.act_id, a.registry_id, a.adilet_code, a.title, a.official_name, r.revision_date, r.source, r.source_url, r.status,
			r.fetched_at, r.attention, r.api_problem, (SELECT COUNT(*) FROM measure_items m WHERE m.revision_id = r.id) AS items,
			COALESCE(a.active_revision_id = r.id, false) AS active`).
		Joins("JOIN legal_acts AS a ON a.id = r.act_id")
	if status != "" {
		query = query.Where("r.status = ?", status)
	}
	return rows, query.Order("r.fetched_at DESC, r.id DESC").Limit(limit).Scan(&rows).Error
}

// ErrRevisionNotPending — одобрить или отклонить можно только редакцию pending.
var ErrRevisionNotPending = errors.New("revision is not pending")

// ApproveLegalActRevision — редакция pending становится действующей, прежняя действующая — superseded.
func (r *Repository) ApproveLegalActRevision(ctx context.Context, id, userID int64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var revision LegalActRevision
		if err := tx.Omit("Content").First(&revision, id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if revision.Status != "pending" {
			return ErrRevisionNotPending
		}
		var act LegalAct
		if err := tx.First(&act, revision.ActID).Error; err != nil {
			return err
		}
		if act.ActiveRevisionID != nil {
			if err := tx.Model(&LegalActRevision{}).Where("id = ?", *act.ActiveRevisionID).Update("status", "superseded").Error; err != nil {
				return err
			}
		}
		now := time.Now().UTC()
		if err := tx.Model(&LegalActRevision{}).Where("id = ?", id).
			Updates(map[string]any{"status": "approved", "approved_by": userID, "approved_at": now}).Error; err != nil {
			return err
		}
		return tx.Model(&LegalAct{}).Where("id = ?", act.ID).Updates(map[string]any{"active_revision_id": id, "updated_at": now}).Error
	})
}

// RejectLegalActRevision — редакция pending отклонена (в поиске не участвует, остаётся в истории).
func (r *Repository) RejectLegalActRevision(ctx context.Context, id, userID int64) error {
	result := r.db.WithContext(ctx).Model(&LegalActRevision{}).Where("id = ? AND status = 'pending'", id).
		Updates(map[string]any{"status": "rejected", "approved_by": userID, "approved_at": time.Now().UTC()})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		if _, err := r.LegalActRevisionByID(ctx, id); err != nil {
			return err
		}
		return ErrRevisionNotPending
	}
	return nil
}

// LegalActsCheck — запуск недельной проверки.
type LegalActsCheck struct {
	ID         int64      `gorm:"primaryKey" json:"id"`
	Trigger    string     `gorm:"column:trigger" json:"trigger"`
	UserID     *int64     `gorm:"column:user_id" json:"userId"`
	Status     string     `gorm:"column:status" json:"status"`
	Checked    int        `gorm:"column:checked" json:"checked"`
	Changed    int        `gorm:"column:changed" json:"changed"`
	Failed     int        `gorm:"column:failed" json:"failed"`
	Report     JSON       `gorm:"column:report;type:jsonb" json:"report"`
	StartedAt  time.Time  `gorm:"column:started_at" json:"startedAt"`
	FinishedAt *time.Time `gorm:"column:finished_at" json:"finishedAt"`
}

func (LegalActsCheck) TableName() string { return "legal_acts_checks" }

// ErrCheckRunning — проверка уже идёт.
var ErrCheckRunning = errors.New("legal acts check is running")

// StartLegalActsCheck — новая проверка; идущая меньше часа — ErrCheckRunning (зависшая старше часа не мешает).
func (r *Repository) StartLegalActsCheck(ctx context.Context, trigger string, userID *int64) (LegalActsCheck, error) {
	var running int64
	if err := r.db.WithContext(ctx).Model(&LegalActsCheck{}).Where("status = 'running' AND started_at > ?", time.Now().Add(-time.Hour)).Count(&running).Error; err != nil {
		return LegalActsCheck{}, err
	}
	if running > 0 {
		return LegalActsCheck{}, ErrCheckRunning
	}
	check := LegalActsCheck{Trigger: trigger, UserID: userID, Status: "running", Report: JSON("{}"), StartedAt: time.Now().UTC()}
	return check, r.db.WithContext(ctx).Create(&check).Error
}

// FinishLegalActsCheck — итог проверки.
func (r *Repository) FinishLegalActsCheck(ctx context.Context, check LegalActsCheck) error {
	return r.db.WithContext(ctx).Model(&LegalActsCheck{}).Where("id = ?", check.ID).
		Updates(map[string]any{"status": check.Status, "checked": check.Checked, "changed": check.Changed, "failed": check.Failed,
			"report": check.Report, "finished_at": time.Now().UTC()}).Error
}

// LegalActsChecks — последние проверки.
func (r *Repository) LegalActsChecks(ctx context.Context, limit int) ([]LegalActsCheck, error) {
	checks := []LegalActsCheck{}
	return checks, r.db.WithContext(ctx).Order("started_at DESC").Limit(limit).Find(&checks).Error
}

// ScanNumber — последний просмотренный номер решений в серии (0 — не смотрели).
func (r *Repository) ScanNumber(ctx context.Context, series string) (int, error) {
	var numbers []int
	err := r.db.WithContext(ctx).Table("legal_acts_scan").Where("series = ?", series).Pluck("last_number", &numbers).Error
	if err != nil || len(numbers) == 0 {
		return 0, err
	}
	return numbers[0], nil
}

// SetScanNumber — запомнить последний просмотренный номер (меньше прежнего не становится).
func (r *Repository) SetScanNumber(ctx context.Context, series string, number int) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO legal_acts_scan (series, last_number, updated_at) VALUES (?, ?, now())
		ON CONFLICT (series) DO UPDATE SET last_number = GREATEST(legal_acts_scan.last_number, EXCLUDED.last_number), updated_at = now()`,
		series, number).Error
}

// SuggestionGroup — код прошлой редакции в перечнях: предложенные коды, откуда, сколько строк и в каких актах.
type SuggestionGroup struct {
	CodePrefix       string    `json:"codePrefix"`
	SuggestedCodes   TextArray `json:"suggestedCodes" gorm:"type:text[]"`
	SuggestionSource string    `json:"suggestionSource"`
	SuggestionStatus string    `json:"suggestionStatus"`
	Items            int       `json:"items"`
	Acts             string    `json:"acts"`
	Quote            string    `json:"quote"`
}

// SuggestionGroups — коды прошлой редакции в действующих редакциях, ещё не подтверждённые и не отклонённые.
func (r *Repository) SuggestionGroups(ctx context.Context) ([]SuggestionGroup, error) {
	groups := []SuggestionGroup{}
	err := r.db.WithContext(ctx).Table("measure_items AS m").
		Select(`m.code_prefix, m.suggested_codes, m.suggestion_source, m.suggestion_status, COUNT(*) AS items,
			string_agg(DISTINCT a.registry_id, ', ') AS acts, left(min(m.source_quote), 300) AS quote`).
		Joins("JOIN legal_acts AS a ON a.active_revision_id = m.revision_id").
		Where("m.needs_review AND m.suggestion_status IN ('', 'proposed')").
		Group("m.code_prefix, m.suggested_codes, m.suggestion_source, m.suggestion_status").Order("m.code_prefix").Scan(&groups).Error
	return groups, err
}

// ApplySuggestion — администратор выбрал новый код для кода прошлой редакции: у всех строк с этим кодом
// (needs_review) — новый код, статус approved, строка больше не «под вопросом»; reject — предложение отклонено.
func (r *Repository) ApplySuggestion(ctx context.Context, oldCode, newCode string, reject bool) (int64, error) {
	updates := map[string]any{"suggestion_status": "approved", "suggested_codes": TextArray{newCode}, "needs_review": false,
		"review_note": "код прошлой редакции заменён администратором на " + newCode}
	if reject {
		updates = map[string]any{"suggestion_status": "rejected"}
	}
	result := r.db.WithContext(ctx).Model(&MeasureItem{}).Where("code_prefix = ? AND needs_review", oldCode).Updates(updates)
	return result.RowsAffected, result.Error
}

// ApprovedSuggestions — подтверждённые замены кодов прошлой редакции: переносятся в новые редакции и при
// повторном разборе.
func (r *Repository) ApprovedSuggestions(ctx context.Context) (map[string]TextArray, error) {
	var rows []struct {
		CodePrefix     string
		SuggestedCodes TextArray `gorm:"type:text[]"`
	}
	err := r.db.WithContext(ctx).Table("measure_items").Select("DISTINCT code_prefix, suggested_codes").
		Where("suggestion_status = 'approved'").Scan(&rows).Error
	approved := map[string]TextArray{}
	for _, row := range rows {
		approved[row.CodePrefix] = row.SuggestedCodes
	}
	return approved, err
}

// NomenclatureHasPrefix — в текущей номенклатуре есть код с таким началом.
func (r *Repository) NomenclatureHasPrefix(ctx context.Context, prefix string) (bool, error) {
	var count int64
	err := r.db.WithContext(ctx).Table("tnved_nomenclature").Where("code LIKE ?", prefix+"%").Limit(1).Count(&count).Error
	return count > 0, err
}

// LegalActAmendment — изменяющее решение ЕЭК новее сводной редакции акта.
type LegalActAmendment struct {
	AmendingCode  string     `json:"amendingCode"`
	ActID         int64      `json:"actId"`
	RegistryID    string     `json:"registryId"`
	ActCode       string     `json:"actCode"`
	ActRevision   *time.Time `json:"actRevision"`
	AmendingTitle string     `json:"amendingTitle"`
	AmendingDate  *time.Time `json:"amendingDate"`
	FoundAt       time.Time  `json:"foundAt"`
}

// SaveAmendment — найденное изменяющее решение (уже известное не меняется).
func (r *Repository) SaveAmendment(ctx context.Context, code string, actID int64, title string, date *time.Time) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO legal_act_amendments (amending_code, act_id, amending_title, amending_date)
		VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`, code, actID, title, date).Error
}

// OpenAmendments — изменяющие решения, которые сводная редакция акта ещё не учла (её дата не новее изменения)
// и администратор не отметил как учтённые.
func (r *Repository) OpenAmendments(ctx context.Context) ([]LegalActAmendment, error) {
	rows := []LegalActAmendment{}
	err := r.db.WithContext(ctx).Table("legal_act_amendments AS m").
		Select(`m.amending_code, m.act_id, a.registry_id, a.adilet_code AS act_code, r.revision_date AS act_revision,
			m.amending_title, m.amending_date, m.found_at`).
		Joins("JOIN legal_acts AS a ON a.id = m.act_id").
		Joins("LEFT JOIN legal_act_revisions AS r ON r.id = a.active_revision_id").
		Where("m.resolved_at IS NULL AND (r.revision_date IS NULL OR m.amending_date IS NULL OR m.amending_date > r.revision_date)").
		Order("m.found_at DESC").Scan(&rows).Error
	return rows, err
}

// ResolveAmendment — администратор отметил изменение как учтённое.
func (r *Repository) ResolveAmendment(ctx context.Context, code string, actID int64) error {
	result := r.db.WithContext(ctx).Exec("UPDATE legal_act_amendments SET resolved_at = now() WHERE amending_code = ? AND act_id = ? AND resolved_at IS NULL", code, actID)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrNotFound
	}
	return result.Error
}

// LegalActRow — акт в списке «Локальная база актов»: сведения из реестра, действующая редакция, сколько строк.
type LegalActRow struct {
	ID               int64      `json:"id"`
	RegistryID       string     `json:"registryId"`
	AdiletCode       string     `json:"adiletCode"`
	Kind             string     `json:"kind"`
	Scope            string     `json:"scope"`
	Title            string     `json:"title"`
	OfficialName     string     `json:"officialName"`
	MeasureType      string     `json:"measureType"`
	ValidFrom        *time.Time `json:"validFrom"`
	ValidTo          *time.Time `json:"validTo"`
	ValidToEstimated bool       `json:"validToEstimated"`
	ActiveRevisionID *int64     `json:"activeRevisionId"`
	RevisionDate     *time.Time `json:"revisionDate"`
	SourceURL        string     `json:"sourceUrl"`
	Items            int        `json:"items"`
	NeedsReview      int        `json:"needsReview"`
}

// LegalActRows — акты локальной базы. code — только акты, в действующей редакции которых есть строка на этот код
// (строка с началом кода или глубже него); text — по названию, номеру реестра или коду adilet.
func (r *Repository) LegalActRows(ctx context.Context, code, text string) ([]LegalActRow, error) {
	rows := []LegalActRow{}
	query := r.db.WithContext(ctx).Table("legal_acts AS a").
		Select(`a.id, a.registry_id, a.adilet_code, a.kind, a.scope, a.title, a.official_name, a.measure_type, a.valid_from, a.valid_to,
			a.valid_to_estimated, a.active_revision_id, r.revision_date, COALESCE(r.source_url, '') AS source_url,
			(SELECT COUNT(*) FROM measure_items m WHERE m.revision_id = a.active_revision_id) AS items,
			(SELECT COUNT(*) FROM measure_items m WHERE m.revision_id = a.active_revision_id AND m.needs_review) AS needs_review`).
		Joins("LEFT JOIN legal_act_revisions AS r ON r.id = a.active_revision_id")
	if code != "" {
		query = query.Where(`EXISTS (SELECT 1 FROM measure_items m WHERE m.revision_id = a.active_revision_id
			AND (? LIKE m.code_prefix || '%' OR m.code_prefix LIKE ?))`, code, code+"%")
	}
	if text != "" {
		like := "%" + text + "%"
		query = query.Where("a.title ILIKE ? OR a.official_name ILIKE ? OR a.registry_id ILIKE ? OR a.adilet_code ILIKE ?", like, like, like, like)
	}
	return rows, query.Order("a.registry_id, a.id").Scan(&rows).Error
}
