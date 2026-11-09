package tnvedagent

// Источник мер «Документов для ввоза»: tnved (справка tnved.info), local (локальная база актов) или both (ответ
// по справке, сравнение с локальной базой в фоне). По умолчанию — TNVED_DOCUMENTS_SOURCE; администратор
// переключает на странице «Обновление данных», выбор хранится в app_settings и действует сразу.

import (
	"context"
	"errors"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

const documentsSourceSetting = "documents_source"

func validDocumentsSource(source string) bool {
	return source == "tnved" || source == "local" || source == "both"
}

// SetDocumentsSource — значение по умолчанию из TNVED_DOCUMENTS_SOURCE (неизвестное — tnved).
func (s *TNVEDAgentService) SetDocumentsSource(source string) {
	if !validDocumentsSource(source) {
		source = "tnved"
	}
	s.documentsSource.Store(source)
}

// DocumentsSource — текущий источник мер.
func (s *TNVEDAgentService) DocumentsSource() string {
	if source, ok := s.documentsSource.Load().(string); ok {
		return source
	}
	return "tnved"
}

// LoadDocumentsSource — выбор администратора из базы (при запуске); не задан — остаётся значение по умолчанию.
func (s *TNVEDAgentService) LoadDocumentsSource(ctx context.Context) error {
	source, err := s.repository.Setting(ctx, documentsSourceSetting)
	if err == nil && validDocumentsSource(source) {
		s.documentsSource.Store(source)
	}
	return err
}

// ErrLocalActsEmpty — в локальной базе нет ни одного акта с действующей редакцией: переключать на неё нельзя.
var ErrLocalActsEmpty = errors.New("local legal acts base is empty")

// ChangeDocumentsSource — администратор переключил источник; local и both — только при загруженной локальной базе.
func (s *TNVEDAgentService) ChangeDocumentsSource(ctx context.Context, source string, userID int64) error {
	if !validDocumentsSource(source) {
		return &service.ValidationError{Field: "source", Message: "Источник: tnved, local или both"}
	}
	if source != "tnved" {
		count, err := s.repository.ActiveLegalActs(ctx)
		if err != nil {
			return err
		}
		if count == 0 {
			return ErrLocalActsEmpty
		}
	}
	if err := s.repository.SaveSetting(ctx, documentsSourceSetting, source, userID); err != nil {
		return err
	}
	s.documentsSource.Store(source)
	return nil
}
