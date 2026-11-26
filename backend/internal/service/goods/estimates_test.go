package goods

import (
	"context"
	"encoding/base64"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

func TestValidateGoodsPhotoData(t *testing.T) {
	valid := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("png"))
	if err := validateGoodsPhotoData(valid); err != nil {
		t.Fatalf("valid photo rejected: %v", err)
	}
	if err := validateGoodsPhotoData("data:image/gif;base64," + base64.StdEncoding.EncodeToString([]byte("gif"))); err == nil {
		t.Fatal("unsupported image type should be rejected")
	}
	if err := validateGoodsPhotoData("data:image/png;base64,not-base64"); err == nil {
		t.Fatal("invalid base64 should be rejected")
	}
	if err := validateGoodsPhotoData(photostore.RefPrefix + strings.Repeat("a", 64) + ".jpg"); err != nil {
		t.Fatalf("photo store reference rejected: %v", err)
	}
	if err := validateGoodsPhotoData(photostore.RefPrefix + "../secret.jpg"); err == nil {
		t.Fatal("a malformed reference should be rejected")
	}
}

func TestPreparePhotosPatchStoresPhotosAsReferences(t *testing.T) {
	ctx := context.Background()
	photo := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("png"))
	store := photostore.NewMemory()
	svc := NewGoodsEstimateService(nil)
	svc.SetPhotoStore(store)

	saved, err := svc.preparePhotosPatch(ctx, map[string][]string{"row-1": {photo, photo}, "row-2": {}})
	if err != nil {
		t.Fatal(err)
	}
	if len(saved["row-1"]) != 2 || !photostore.IsRef(saved["row-1"][0]) || saved["row-1"][0] != saved["row-1"][1] {
		t.Fatalf("photos must be saved as references, got %v", saved["row-1"])
	}
	if list, ok := saved["row-2"]; !ok || len(list) != 0 {
		t.Fatalf("an empty list must stay empty to remove the row photos, got %v (%v)", list, ok)
	}
	if back, err := store.DataURL(ctx, saved["row-1"][0]); err != nil || back != photo {
		t.Fatalf("the stored photo must come back as the same data URL, got %q, %v", back, err)
	}

	again, err := svc.preparePhotosPatch(ctx, map[string][]string{"row-1": saved["row-1"]})
	if err != nil || !reflect.DeepEqual(again["row-1"], saved["row-1"]) {
		t.Fatalf("references must be accepted on re-save as they are, got %v, %v", again["row-1"], err)
	}
	if _, err := svc.preparePhotosPatch(ctx, map[string][]string{"row-1": {"data:image/gif;base64,R0lG"}}); err == nil {
		t.Fatal("an unsupported photo must be rejected")
	}
}

func TestPreparePhotosPatchFailsWhenPhotoStoreFails(t *testing.T) {
	errR2 := errors.New("r2 down")
	svc := NewGoodsEstimateService(nil)
	svc.SetPhotoStore(photostore.NewFailing(errR2))
	photo := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("png"))
	if _, err := svc.preparePhotosPatch(context.Background(), map[string][]string{"row-1": {photo}}); !errors.Is(err, errR2) {
		t.Fatalf("a photo store write error must fail the patch, got %v", err)
	}
}

func TestPreparePhotosPatchWithoutPhotoStoreKeepsDataURLs(t *testing.T) {
	photo := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte("jpg"))
	photos := map[string][]string{"row-1": {photo}}
	saved, err := NewGoodsEstimateService(nil).preparePhotosPatch(context.Background(), photos)
	if err != nil || !reflect.DeepEqual(saved, photos) {
		t.Fatalf("without a photo store data URLs must be saved as they are, got %v, %v", saved, err)
	}
}
