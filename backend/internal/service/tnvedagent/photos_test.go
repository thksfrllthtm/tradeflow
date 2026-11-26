package tnvedagent

// Фото в хранилище: в сессии — ссылки, а модель для фото получает data URL. Без хранилища — data URL, как раньше.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

func TestSessionPhotosStoredAsRefsSentAsDataURLs(t *testing.T) {
	ctx := context.Background()
	flashProvider, flashServer := newFakeProvider(t, textReply("- Вид товара: секатор."))
	_, proServer := newFakeProvider(t, textReply("не должен вызываться"))
	newAgent := func() *TNVEDAgentService {
		return NewTNVEDAgentService(nil, testClient(proServer, "deepseek-v4-pro", "high", false), testClient(flashServer, "deepseek-flash", "", true), nil, AgentSettings{})
	}
	agent := newAgent()
	agent.SetPhotos(photostore.NewMemory())
	data, stored, err := agent.takePhotos(ctx, []string{testPhoto})
	if err != nil || len(stored) != 1 || !photostore.IsRef(stored[0]) || data[0] != testPhoto {
		t.Fatalf("фото в хранилище: data %v stored %v err %v", data, stored, err)
	}
	// Ссылку из браузера (фото уже в хранилище) принимаем, для ИИ — её data URL.
	if again, refs, err := agent.takePhotos(ctx, stored); err != nil || again[0] != testPhoto || refs[0] != stored[0] {
		t.Fatalf("ссылка: data %v stored %v err %v", again, refs, err)
	}
	if _, _, err := agent.takePhotos(ctx, []string{photostore.RefPrefix + strings.Repeat("0", 64) + ".jpg"}); err == nil {
		t.Fatal("ссылка на фото, которого нет в хранилище, принята")
	}

	raw, _ := json.Marshal(stored)
	photos := agent.sessionPhotos(ctx, repository.TNVEDAgentSession{Photos: repository.JSON(raw)})
	if note, _ := agent.photoNote(ctx, photos, nil, nil, func(string, any) {}); note == nil {
		t.Fatal("описание фото не составлено")
	}
	if len(flashProvider.bodies) != 1 || !strings.Contains(flashProvider.bodies[0], testPhoto) || strings.Contains(flashProvider.bodies[0], photostore.RefPrefix) {
		t.Fatalf("модель для фото получила не data URL: %v", flashProvider.bodies)
	}

	plain := newAgent()
	if _, stored, err := plain.takePhotos(ctx, []string{testPhoto}); err != nil || stored[0] != testPhoto {
		t.Fatalf("без хранилища фото остаётся data URL: %v %v", stored, err)
	}
}

// Хранилище недоступно — фото из запроса не принимаются; ссылка на фото больше лимита — ошибка проверки.
func TestTakePhotosStoreFailureAndOversizedRef(t *testing.T) {
	ctx := context.Background()
	errR2 := errors.New("r2 down")
	agent := NewTNVEDAgentService(nil, nil, nil, nil, AgentSettings{})
	agent.SetPhotos(photostore.NewFailing(errR2))
	if _, _, err := agent.takePhotos(ctx, []string{testPhoto}); !errors.Is(err, errR2) {
		t.Fatalf("сбой записи: %v", err)
	}
	store := photostore.NewMemory()
	agent.SetPhotos(store)
	big, err := store.Put(ctx, "data:image/png;base64,"+base64.StdEncoding.EncodeToString(make([]byte, agentMaxPhotoBytes+1024)))
	if err != nil {
		t.Fatal(err)
	}
	var validation *service.ValidationError
	if _, _, err := agent.takePhotos(ctx, []string{big}); !errors.As(err, &validation) {
		t.Fatalf("большое фото по ссылке: %v", err)
	}
}

// Недоступное фото сессии остаётся пустым на своём месте: номера image_ref не сдвигаются, а модели пустая
// строка не отправляется.
func TestSessionPhotosKeepPositions(t *testing.T) {
	ctx := context.Background()
	store := photostore.NewMemory()
	agent := NewTNVEDAgentService(nil, nil, nil, nil, AgentSettings{})
	agent.SetPhotos(store)
	ref, err := store.Put(ctx, testPhoto)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal([]string{photostore.RefPrefix + strings.Repeat("0", 64) + ".jpg", ref})
	photos := agent.sessionPhotos(ctx, repository.TNVEDAgentSession{Photos: repository.JSON(raw)})
	if len(photos) != 2 || photos[0] != "" || photos[1] != testPhoto {
		t.Fatalf("фото сессии: %q", photos)
	}
	if got := availablePhotos(photos); len(got) != 1 || got[0] != testPhoto {
		t.Fatalf("доступные фото: %q", got)
	}
	runner := &agentRunner{vision: true, photos: photos, transcript: []map[string]any{{"role": "user", "content": []any{
		map[string]any{"type": "image_ref", "index": float64(0)}, map[string]any{"type": "image_ref", "index": float64(1)},
	}}}}
	content, _ := runner.materialize()[1].Content.([]map[string]any)
	if len(content) != 1 || content[0]["image_url"].(map[string]string)["url"] != testPhoto {
		t.Fatalf("модели ушло: %v", content)
	}
}
