package gloves

import (
	"context"
	"fmt"
	"io"
	"log"
	"runtime/debug"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/sync/errgroup"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

const (
	tablePhotoSize    = 240 // миниатюра для таблицы, px
	tablePhotoQuality = 75
	photoWorkers      = 4 // строк с фото и подсказкой одновременно
	suggestTimeout    = 60 * time.Second

	maxModels     = 500
	maxModelRunes = 200
	maxNameRunes  = 300
	maxBrandRunes = 100
)

// Repository — справочник моделей перчаток.
type Repository interface {
	GloveModelsByKeys(ctx context.Context, keys []string) ([]repository.GloveModel, error)
	GloveModels(ctx context.Context) ([]repository.GloveModel, error)
	UpsertGloveModels(ctx context.Context, models []repository.GloveModel) error
}

type Service struct {
	repo   Repository
	vision Vision
}

// NewService — vision == nil: работаем без подсказок ИИ.
func NewService(repo Repository, vision Vision) *Service {
	return &Service{repo: repo, vision: vision}
}

// Parse читает файл поставщика и файл вагона (wagon == nil — его нет), подставляет наименования, коды и марки из
// справочника, а для новых моделей с фото спрашивает подсказку ИИ.
func (s *Service) Parse(ctx context.Context, detail io.ReaderAt, detailSize int64, wagon io.ReaderAt, wagonSize int64, wagonName string) (ParseResult, error) {
	parsed, err := ParseDetail(detail, detailSize)
	if err != nil {
		return ParseResult{}, err
	}
	result := ParseResult{Rows: make([]ParsedRow, len(parsed.Rows)), Warnings: parsed.Warnings}
	if wagon != nil {
		lines, err := ParseWagon(wagon, wagonSize, wagonName)
		if err != nil {
			return ParseResult{}, err
		}
		result.Wagon = &lines
	}

	keys := make([]string, len(parsed.Rows))
	for i, row := range parsed.Rows {
		keys[i] = ModelKey(row.Model)
	}
	found, err := s.repo.GloveModelsByKeys(ctx, keys)
	if err != nil {
		return ParseResult{}, fmt.Errorf("модели партии в справочнике перчаток: %w", err)
	}
	known := map[string]repository.GloveModel{}
	for _, model := range found {
		known[model.ModelKey] = model
	}
	catalog, err := s.repo.GloveModels(ctx)
	if err != nil {
		return ParseResult{}, fmt.Errorf("справочник перчаток: %w", err)
	}
	result.Names = slices.Clone(SampleNames)
	for _, model := range catalog {
		if name := (NameCode{Name: model.Name, Code: model.Code}); !slices.Contains(result.Names, name) {
			result.Names = append(result.Names, name)
		}
	}

	suggestCtx, cancel := context.WithTimeout(ctx, suggestTimeout)
	defer cancel()
	var workers errgroup.Group
	workers.SetLimit(photoWorkers)
	for i, row := range parsed.Rows {
		model, ok := known[keys[i]]
		result.Rows[i] = ParsedRow{No: row.No, Model: row.Model, Places: row.Places, PairsPerPlace: row.PairsPerPlace, Pairs: row.Pairs,
			PlaceKg: row.PlaceKg, GrossKg: row.GrossKg, PackText: row.PackText, Brand: brand(row.PackText, model.Brand), SavedBrand: model.Brand,
			Name: model.Name, Code: model.Code, Known: ok}
		workers.Go(func() error {
			// panic в горутине остановила бы весь сервер: строка остаётся без фото или подсказки.
			defer func() {
				if cause := recover(); cause != nil {
					log.Printf("gloves: фото и подсказка, строка %d: panic: %v\n%s", i+1, cause, debug.Stack())
				}
			}()
			out := &result.Rows[i]
			out.GlovePhoto = thumb(row.GlovePhoto, tablePhotoSize, tablePhotoQuality)
			out.PackPhoto = thumb(row.PackPhoto, tablePhotoSize, tablePhotoQuality)
			if !ok && s.vision != nil {
				out.Suggestion = suggest(suggestCtx, s.vision, row, result.Names, catalog)
			}
			return nil
		})
	}
	_ = workers.Wait() // работники ошибок не возвращают: без фото и подсказки строка остаётся
	if err := ctx.Err(); err != nil {
		return ParseResult{}, err
	}
	return result, nil
}

// brand — марка строки: текст упаковки важнее справочника; «无品牌» и «无» — марки нет.
func brand(packText, saved string) string {
	switch packText {
	case "":
		return saved
	case "无品牌", "无":
		return ""
	}
	return packText
}

// SaveModels записывает подтверждённые сотрудником модели в справочник; у повторяющихся берётся последняя.
func (s *Service) SaveModels(ctx context.Context, userID int64, models []ModelInput) error {
	if len(models) > maxModels {
		return invalid("models", "Слишком много моделей: не больше %d за раз", maxModels)
	}
	var rows []repository.GloveModel
	index := map[string]int{}
	for i, input := range models {
		row := repository.GloveModel{ModelKey: ModelKey(input.Model), Model: strings.TrimSpace(input.Model), Name: strings.TrimSpace(input.Name),
			Code: strings.TrimSpace(input.Code), Brand: strings.TrimSpace(input.Brand), UpdatedBy: &userID}
		switch {
		case row.ModelKey == "":
			return invalid("models", "Строка %d: не указана модель", i+1)
		case utf8.RuneCountInString(row.Model) > maxModelRunes:
			return invalid("models", "Строка %d: модель длиннее %d символов", i+1, maxModelRunes)
		case row.Name == "":
			return invalid("models", "Модель %s: не указано наименование", row.Model)
		case utf8.RuneCountInString(row.Name) > maxNameRunes:
			return invalid("models", "Модель %s: наименование длиннее %d символов", row.Model, maxNameRunes)
		case len(row.Code) != 10 || strings.Trim(row.Code, "0123456789") != "":
			return invalid("models", "Модель %s: код ТН ВЭД — ровно 10 цифр", row.Model)
		case utf8.RuneCountInString(row.Brand) > maxBrandRunes:
			return invalid("models", "Модель %s: марка длиннее %d символов", row.Model, maxBrandRunes)
		}
		if at, ok := index[row.ModelKey]; ok {
			rows[at] = row
			continue
		}
		index[row.ModelKey] = len(rows)
		rows = append(rows, row)
	}
	if len(rows) == 0 {
		return nil
	}
	if err := s.repo.UpsertGloveModels(ctx, rows); err != nil {
		return fmt.Errorf("запись справочника перчаток: %w", err)
	}
	return nil
}
