package marking

// Сервис раздела: разбор файла с памятью решений человека и ИИ, запись решений, переключатели моделей.

import (
	"context"
	"io"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// Repository — память решений человека и настройки приложения (app_settings).
type Repository interface {
	MarkingDecisions(ctx context.Context) (map[string]string, error)
	SaveMarkingDecision(ctx context.Context, field, sourceKey, source, value string, userID int64) error
	Setting(ctx context.Context, key string) (string, error)
	SaveSetting(ctx context.Context, key, value string, userID int64) error
}

// SlotModel — модель слота ИИ; Configured — у сервера есть её ключ и название.
type SlotModel interface {
	Model
	Configured() bool
}

// aiSettings — переключатели слотов в app_settings: первый (TNVED_AI_*) и второй (TNVED_AI_SHADOW_*).
var aiSettings = [2]string{"marking_ai_first_enabled", "marking_ai_second_enabled"}

type Service struct {
	repository Repository
	slot       func(first bool) SlotModel
}

// NewService — slot отдаёт модель слота: first — первый, иначе второй; никогда не nil.
func NewService(repository Repository, slot func(first bool) SlotModel) *Service {
	return &Service{repository: repository, slot: slot}
}

// AIStatus — какие модели ответили и что сломалось.
type AIStatus struct {
	Used  []string `json:"used"`
	Error string   `json:"error"`
}

// ParseResponse — результат разбора (поля Result — на верхнем уровне JSON) и итог ИИ.
type ParseResponse struct {
	*Result
	AI AIStatus `json:"ai"`
}

// Process — разбор Excel: прошлые решения человека, словарь, затем включённые и настроенные модели.
func (s *Service) Process(ctx context.Context, file io.ReaderAt, size int64, fileName, sheet string) (*ParseResponse, error) {
	learned, err := s.repository.MarkingDecisions(ctx)
	if err != nil {
		return nil, err
	}
	result, err := Parse(file, size, fileName, sheet, learned)
	if err != nil {
		return nil, err
	}
	enabled, err := s.enabled(ctx)
	if err != nil {
		return nil, err
	}
	var models []Model
	for i, on := range enabled {
		if model := s.slot(i == 0); on && model.Configured() {
			models = append(models, model)
		}
	}
	used, problem := Resolve(ctx, result, models)
	return &ParseResponse{Result: result, AI: AIStatus{Used: used, Error: problem}}, nil
}

// SaveDecision — запомнить решение человека: этот текст из файла в этом поле больше не спрашивается.
func (s *Service) SaveDecision(ctx context.Context, field, source, value string, userID int64) error {
	options := Options(field)
	switch {
	case options == nil:
		return &service.ValidationError{Field: "field", Message: "Это поле не выбирается из списка"}
	case !slices.Contains(options, value):
		return &service.ValidationError{Field: "value", Message: "Значения «" + value + "» нет в списке сайта"}
	case strings.TrimSpace(source) == "":
		return &service.ValidationError{Field: "source", Message: "Не указан текст из файла"}
	case utf8.RuneCountInString(source) > 500: // для вида обуви и сезона источник — всё наименование
		return &service.ValidationError{Field: "source", Message: "Текст из файла длиннее 500 символов"}
	}
	return s.repository.SaveMarkingDecision(ctx, field, NormKey(source), source, value, userID)
}

// AIModel — переключатель модели слота; Available — у сервера есть ключ.
type AIModel struct {
	Name      string `json:"name"`
	Enabled   bool   `json:"enabled"`
	Available bool   `json:"available"`
}

type AISettings struct {
	First  AIModel `json:"first"`
	Second AIModel `json:"second"`
}

// enabled — переключатели слотов; не задано — включено.
func (s *Service) enabled(ctx context.Context) ([2]bool, error) {
	var enabled [2]bool
	for i, key := range aiSettings {
		value, err := s.repository.Setting(ctx, key)
		if err != nil {
			return enabled, err
		}
		enabled[i] = value != "false"
	}
	return enabled, nil
}

func (s *Service) AISettings(ctx context.Context) (AISettings, error) {
	enabled, err := s.enabled(ctx)
	if err != nil {
		return AISettings{}, err
	}
	model := func(i int) AIModel {
		slot := s.slot(i == 0)
		return AIModel{Name: slot.Name(), Enabled: enabled[i], Available: slot.Configured()}
	}
	return AISettings{First: model(0), Second: model(1)}, nil
}

func (s *Service) SetAISettings(ctx context.Context, firstEnabled, secondEnabled bool, userID int64) (AISettings, error) {
	for i, on := range [2]bool{firstEnabled, secondEnabled} {
		value := "false"
		if on {
			value = "true"
		}
		if err := s.repository.SaveSetting(ctx, aiSettings[i], value, userID); err != nil {
			return AISettings{}, err
		}
	}
	return s.AISettings(ctx)
}
