package marking

// Сервис раздела: разбор файла словарём и ИИ, переключатели моделей; загруженные файлы — files.go. Ответы человека
// на будущее не запоминаются, действуют только в своём файле: один и тот же текст из файла («кожа») бывает разным по
// смыслу (натуральная или искусственная), и запомненный ответ молча подставлял бы неверное значение.

import (
	"context"
	"errors"
	"io"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

// Repository — настройки приложения (app_settings).
type Repository interface {
	Setting(ctx context.Context, key string) (string, error)
	SaveSetting(ctx context.Context, key, value string, userID int64) error
}

// SlotModel — модель слота ИИ; Configured — у сервера есть её ключ и название; Vision — смотрит фото;
// Models — какие модели можно выбрать в слоте.
type SlotModel interface {
	Model
	VisionModel
	Configured() bool
	Vision() bool
	Models() []string
}

// aiSettings — переключатели слотов в app_settings: первый (TNVED_AI_*) и второй (TNVED_AI_SHADOW_*);
// modelSettings — выбранные для маркировок модели слотов (не задано — модель агента ТН ВЭД).
var (
	aiSettings    = [2]string{"marking_ai_first_enabled", "marking_ai_second_enabled"}
	modelSettings = [2]string{"marking_ai_first_model", "marking_ai_second_model"}
)

type Service struct {
	repository Repository
	files      FileRepository
	sources    SourceStore
	slot       func(first bool, model string) SlotModel

	photoMu sync.Mutex
	photos  []*filePhotos // последние открытые фото файлов (files.go), новые в конце

	optionsMu sync.Mutex // добавленные значения списков (options.go) и сохранение правила

	shipmentLocks sync.Map // id отправителя (клиент или карго) → chan struct{} ёмкости 1: замок отправки (lockClient, shipments.go)

	// Moderate запускает имитацию модерации заказа клиента после отправки (Submit): по умолчанию — в фоне через
	// moderationDelay; тесты подменяют (сразу или никогда).
	Moderate func(run func())
}

// moderationDelay — через сколько после отправки заказ клиента «проходит модерацию» (имитация, Submit).
const moderationDelay = 10 * time.Second

// NewService — files — загруженные файлы в БД, sources — их исходные Excel (R2); slot отдаёт модель слота: first —
// первый, иначе второй; model — выбранная для маркировок, "" или не из списка слота — модель агента ТН ВЭД; никогда
// не nil.
func NewService(repository Repository, files FileRepository, sources SourceStore, slot func(first bool, model string) SlotModel) *Service {
	return &Service{repository: repository, files: files, sources: sources, slot: slot,
		Moderate: func(run func()) { time.AfterFunc(moderationDelay, run) }}
}

// AIStatus — какие модели ответили и что сломалось; Skipped — у проверки: сколько разных сочетаний ИИ не проверил
// (их проверила только программа).
type AIStatus struct {
	Used    []string `json:"used"`
	Error   string   `json:"error"`
	Skipped int      `json:"skipped,omitempty"`
}

// ParseResponse — результат разбора (поля Result — на верхнем уровне JSON) и итог ИИ.
type ParseResponse struct {
	*Result
	AI AIStatus `json:"ai"`
}

// Process — разбор Excel: словарь, затем включённые и настроенные модели и, в спорных случаях, фото (ResolvePhotos).
func (s *Service) Process(ctx context.Context, file io.ReaderAt, size int64, fileName, sheet string) (*ParseResponse, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	result, err := Parse(file, size, fileName, sheet)
	if err != nil {
		return nil, err
	}
	slots, err := s.slots(ctx)
	if err != nil {
		return nil, err
	}
	models := make([]Model, len(slots))
	for i, slot := range slots {
		models[i] = slot
	}
	used, problem := Resolve(ctx, result, models)
	status := AIStatus{Used: used, Error: problem}
	if vision := visionModels(slots); len(vision) > 0 && ctx.Err() == nil && needsPhotos(result) {
		status.add(ResolvePhotos(ctx, result, Photos(file, size, fileName, result.Sheet), vision))
	}
	status.addDeadline(ctx)
	return &ParseResponse{Result: result, AI: status}, nil
}

// slots — включённые переключателями и настроенные слоты по порядку: первый, второй.
func (s *Service) slots(ctx context.Context) ([]SlotModel, error) {
	models, enabled, err := s.slotModels(ctx)
	if err != nil {
		return nil, err
	}
	var out []SlotModel
	for i, model := range models {
		if enabled[i] && model.Configured() {
			out = append(out, model)
		}
	}
	return out, nil
}

// visionModels — модели для фото: те из включённых и настроенных слотов, что смотрят фото, без повторов по имени.
// Других моделей для фото нет: нет работающего текстового ИИ — фото не смотрим.
func visionModels(slots []SlotModel) []VisionModel {
	var out []VisionModel
	for _, model := range slots {
		if model.Vision() && !slices.ContainsFunc(out, func(m VisionModel) bool { return m.Name() == model.Name() }) {
			out = append(out, model)
		}
	}
	return out
}

// addDeadline — общий срок запроса (requestTimeout) истёк: что успели — в ответе, причина — в Error.
func (a *AIStatus) addDeadline(ctx context.Context) {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		a.add(nil, "общий срок 2 мин истёк — часть ответов ИИ не получена")
	}
}

// AIModel — модель слота для маркировок: Name — которой пользуемся сейчас, Enabled — переключатель, Available — у
// сервера есть ключ, Models — из чего можно выбрать (пусто — только модель из окружения или слот не настроен).
type AIModel struct {
	Name      string   `json:"name"`
	Enabled   bool     `json:"enabled"`
	Available bool     `json:"available"`
	Models    []string `json:"models"`
}

// AISettings — слоты маркировок и «Оценить по фото» (Photo: Name — выбранная модель, Enabled — переключатель,
// Available — она среди photoModels, Models — photoModels).
type AISettings struct {
	First  AIModel `json:"first"`
	Second AIModel `json:"second"`
	Photo  AIModel `json:"photo"`
}

// slotModels — модели слотов с учётом выбора для маркировок и переключатели слотов (не задано — включено).
func (s *Service) slotModels(ctx context.Context) ([2]SlotModel, [2]bool, error) {
	var models [2]SlotModel
	var enabled [2]bool
	for i := range models {
		on, err := s.repository.Setting(ctx, aiSettings[i])
		if err != nil {
			return models, enabled, err
		}
		model, err := s.repository.Setting(ctx, modelSettings[i])
		if err != nil {
			return models, enabled, err
		}
		models[i], enabled[i] = s.slot(i == 0, model), on != "false"
	}
	return models, enabled, nil
}

func (s *Service) AISettings(ctx context.Context) (AISettings, error) {
	models, enabled, err := s.slotModels(ctx)
	if err != nil {
		return AISettings{}, err
	}
	var out [2]AIModel
	for i, slot := range models {
		out[i] = AIModel{Name: slot.Name(), Enabled: enabled[i], Available: slot.Configured(), Models: []string{}}
		if slot.Configured() {
			out[i].Models = append(out[i].Models, slot.Models()...)
		}
	}
	photoOn, name, err := s.photoSettings(ctx)
	if err != nil {
		return AISettings{}, err
	}
	photo := s.photoModels()
	return AISettings{First: out[0], Second: out[1],
		Photo: AIModel{Name: name, Enabled: photoOn, Available: slices.Contains(photo, name), Models: photo}}, nil
}

// SetAISettings — переключатели слотов и модели слотов (firstModel, secondModel; "" — не менять), переключатель
// оценки по фото (photoEnabled; nil — не менять) и её модель (photoModel; "" — не менять). Модель не из списка слота
// или photoModels — ошибка проверки, ничего не сохраняется.
func (s *Service) SetAISettings(ctx context.Context, firstEnabled, secondEnabled bool, firstModel, secondModel string,
	photoEnabled *bool, photoModel string, userID int64) (AISettings, error) {
	current, err := s.AISettings(ctx)
	if err != nil {
		return AISettings{}, err
	}
	models := [2]string{firstModel, secondModel}
	for i, slot := range [2]AIModel{current.First, current.Second} {
		if models[i] != "" && !slices.Contains(slot.Models, models[i]) {
			return AISettings{}, &service.ValidationError{Field: [2]string{"firstModel", "secondModel"}[i],
				Message: "Модель «" + models[i] + "» в этом слоте выбрать нельзя"}
		}
	}
	if photoModel != "" && !slices.Contains(current.Photo.Models, photoModel) {
		return AISettings{}, &service.ValidationError{Field: "photoModel",
			Message: "Модель «" + photoModel + "» для фото выбрать нельзя"}
	}
	if photoEnabled != nil {
		if err := s.repository.SaveSetting(ctx, photoEnabledSetting, strconv.FormatBool(*photoEnabled), userID); err != nil {
			return AISettings{}, err
		}
	}
	if photoModel != "" {
		if err := s.repository.SaveSetting(ctx, photoModelSetting, photoModel, userID); err != nil {
			return AISettings{}, err
		}
	}
	for i, on := range [2]bool{firstEnabled, secondEnabled} {
		value := "false"
		if on {
			value = "true"
		}
		if err := s.repository.SaveSetting(ctx, aiSettings[i], value, userID); err != nil {
			return AISettings{}, err
		}
		if models[i] == "" {
			continue
		}
		if err := s.repository.SaveSetting(ctx, modelSettings[i], models[i], userID); err != nil {
			return AISettings{}, err
		}
	}
	return s.AISettings(ctx)
}
