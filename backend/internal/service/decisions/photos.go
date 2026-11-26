package decisions

// Фото записей и подборов в хранилище (photostore): в БД — ссылки /api/photos/…, а хешам, миниатюрам и
// ИИ нужны байты — ссылки загружаются здесь. Без настроек хранилища в БД остаются data URL, как раньше.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
	"golang.org/x/sync/errgroup"
)

// photoUploads — сколько фото загружается в хранилище одновременно (импорт — до 600 фото за порцию).
const photoUploads = 8

// SetPhotos подключает хранилище фото; nil — фото остаются data URL в БД.
func (s *CodeDecisionService) SetPhotos(store *photostore.Store) { s.photos = store }

// LoadPhoto — фото из запроса как data URL (для хеша, миниатюры и ИИ): ссылку загружает из хранилища.
// Ссылки нет в хранилище или фото по ней больше limit байт — ошибка проверки, хранилище недоступно — ошибка.
func LoadPhoto(ctx context.Context, store *photostore.Store, photo string, limit int) (string, error) {
	data, err := store.DataURL(ctx, photo)
	if errors.Is(err, photostore.ErrNotFound) {
		return "", &service.ValidationError{Field: "photos", Message: "Фото не найдено в хранилище — добавьте его заново"}
	}
	if err != nil {
		return "", fmt.Errorf("load photo: %w", err)
	}
	// Ссылку ValidPhoto пропускает без размера: размер проверяется по загруженным байтам.
	if !ValidPhoto(data, limit) {
		return "", &service.ValidationError{Field: "photos", Message: fmt.Sprintf("Фото — JPEG или PNG до %d МБ", limit>>20)}
	}
	return data, nil
}

// PhotoDataURLs — фото из БД как data URL (для ИИ, хешей и миниатюр): ссылки загружаются из хранилища,
// недоступное фото пропускается с записью в журнал.
func PhotoDataURLs(ctx context.Context, store *photostore.Store, photos []string) []string {
	result := make([]string, 0, len(photos))
	for _, photo := range photos {
		data, err := store.DataURL(ctx, photo)
		if err != nil {
			log.Printf("photos: load %s: %v", photo, err)
			continue
		}
		result = append(result, data)
	}
	return result
}

// storePhotos сохраняет фото записей в хранилище (до photoUploads сразу) и заменяет в записях data URL ссылками.
func (s *CodeDecisionService) storePhotos(ctx context.Context, rows []repository.CodeDecision) error {
	photos := make([][]string, len(rows))
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(photoUploads)
	for index := range rows {
		_ = json.Unmarshal(rows[index].Photos, &photos[index])
		for at, photo := range photos[index] {
			group.Go(func() (err error) {
				photos[index][at], err = s.photos.Put(groupCtx, photo)
				return err
			})
		}
	}
	if err := group.Wait(); err != nil {
		return err
	}
	for index := range rows {
		if photos[index] != nil {
			data, _ := json.Marshal(photos[index])
			rows[index].Photos = repository.JSON(data)
		}
	}
	return nil
}
