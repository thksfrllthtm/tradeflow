package decisions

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

// Хранилище фото недоступно — запись и импорт не проходят. Репозитория нет (nil): любой запрос к БД, в том
// числе очистка базы при замене до сохранения фото, уронил бы тест — значит, база не тронута.
func TestPhotoStoreFailureStopsCreateAndImport(t *testing.T) {
	ctx := context.Background()
	errR2 := errors.New("r2 down")
	failing := &CodeDecisionService{photos: photostore.NewFailing(errR2)}
	input := CodeDecisionInput{InvoiceName: "x", Code: "6116102000", Photos: []string{encodeTestImage(t, 200, 150, true, false)}}

	if _, err := failing.Create(ctx, 1, input, "manual"); !errors.Is(err, errR2) {
		t.Fatalf("Create: %v", err)
	}
	if _, _, _, err := failing.Import(ctx, 1, []CodeDecisionInput{input}, ImportOptions{Replace: true}); !errors.Is(err, errR2) {
		t.Fatalf("Import с заменой при сбое записи: %v", err)
	}
	// Ссылку не удалось прочитать из хранилища — импорт прерывается ошибкой, а не строкой с текстом ошибки R2.
	byRef := input
	byRef.Photos = []string{photostore.RefPrefix + strings.Repeat("0", 64) + ".jpg"}
	if _, _, problems, err := failing.Import(ctx, 1, []CodeDecisionInput{byRef}, ImportOptions{Replace: true}); !errors.Is(err, errR2) || len(problems) != 0 {
		t.Fatalf("Import при сбое чтения: %v, строки %v", err, problems)
	}
}

// Ссылка на фото больше лимита не проходит: размер проверяется по загруженным из хранилища байтам.
func TestDecisionRowRejectsOversizedRef(t *testing.T) {
	ctx := context.Background()
	store := photostore.NewMemory()
	ref, err := store.Put(ctx, "data:image/png;base64,"+base64.StdEncoding.EncodeToString(make([]byte, maxDecisionPhotoBytes+1024)))
	if err != nil {
		t.Fatal(err)
	}
	_, err = decisionRow(ctx, store, CodeDecisionInput{InvoiceName: "x", Code: "6116102000", Photos: []string{ref}}, "manual")
	var validation *service.ValidationError
	if !errors.As(err, &validation) {
		t.Fatalf("большое фото по ссылке: %v", err)
	}
}

func TestDecisionRowValidatesAndHashesPhotos(t *testing.T) {
	photo := encodeTestImage(t, 200, 150, true, false)
	row, err := decisionRow(context.Background(), nil, CodeDecisionInput{
		InvoiceName: " Перчатки ", Code: "6116 10 200 0", AgentCode: "4015190000", Photos: []string{photo},
		RejectedCodes: []RejectedCode{{Code: "4015190000", Why: "резина"}, {Code: "6116102000", Why: "тот же код"}}, UnitNetKg: "0,07",
	}, "agent")
	if err != nil {
		t.Fatal(err)
	}
	var hashes []string
	var rejected []RejectedCode
	_ = json.Unmarshal(row.PhotoHashes, &hashes)
	_ = json.Unmarshal(row.RejectedCodes, &rejected)
	if row.Code != "6116102000" || row.InvoiceName != "Перчатки" || row.Status != "pending" || len(hashes) != 1 || len(rejected) != 1 || row.UnitNetKg.String() != "0.07" {
		t.Fatalf("row: %+v hashes %v rejected %v", row, hashes, rejected)
	}
	if _, err := decisionRow(context.Background(), nil, CodeDecisionInput{InvoiceName: "x", Code: "12345"}, "manual"); err == nil {
		t.Fatal("short code accepted")
	}
	if _, err := decisionRow(context.Background(), nil, CodeDecisionInput{Code: "6116102000"}, "manual"); err == nil {
		t.Fatal("decision without any name accepted")
	}
	if _, err := decisionRow(context.Background(), nil, CodeDecisionInput{InvoiceName: "x", Code: "6116102000", Photos: []string{"data:text/html;base64,AAAA"}}, "manual"); err == nil {
		t.Fatal("non-image photo accepted")
	}
}

// С хранилищем фото в записи — ссылки, а хеши и миниатюра считаются по байтам фото (и по ссылке тоже);
// ссылка вместо миниатюры не принимается. Без хранилища — data URL, как раньше.
func TestDecisionPhotosGoToStore(t *testing.T) {
	ctx := context.Background()
	photo := encodeTestImage(t, 200, 150, true, false)
	store := photostore.NewMemory()
	service := &CodeDecisionService{photos: store}
	ref, err := store.Put(ctx, encodeTestImage(t, 200, 150, true, true))
	if err != nil {
		t.Fatal(err)
	}
	rows := make([]repository.CodeDecision, 0, 2)
	for _, input := range [][]string{{photo}, {ref, photo}} {
		row, err := decisionRow(ctx, store, CodeDecisionInput{InvoiceName: "x", Code: "6116102000", Photos: input, Thumb: ref}, "manual")
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, row)
	}
	if err := service.storePhotos(ctx, rows); err != nil {
		t.Fatal(err)
	}
	for index, row := range rows {
		var photos, hashes []string
		_ = json.Unmarshal(row.Photos, &photos)
		_ = json.Unmarshal(row.PhotoHashes, &hashes)
		if len(photos) == 0 || len(hashes) != len(photos) || !strings.HasPrefix(row.Thumb, "data:image/jpeg;base64,") {
			t.Fatalf("row %d: photos %v hashes %v thumb %.40q", index, photos, hashes, row.Thumb)
		}
		for _, stored := range photos {
			if !photostore.IsRef(stored) {
				t.Fatalf("row %d: data URL stored instead of ref: %.40q", index, stored)
			}
		}
	}
	if rows[0].Thumb == rows[1].Thumb {
		t.Fatal("thumb must come from the first photo of each row")
	}
	if _, err := decisionRow(ctx, store, CodeDecisionInput{InvoiceName: "x", Code: "6116102000", Photos: []string{photostore.RefPrefix + strings.Repeat("0", 64) + ".jpg"}}, "manual"); err == nil {
		t.Fatal("ref missing in the store accepted")
	}
	plain, err := decisionRow(ctx, nil, CodeDecisionInput{InvoiceName: "x", Code: "6116102000", Photos: []string{photo}}, "manual")
	if err != nil {
		t.Fatal(err)
	}
	before := string(plain.Photos)
	disabled := []repository.CodeDecision{plain}
	if err := (&CodeDecisionService{}).storePhotos(ctx, disabled); err != nil || string(disabled[0].Photos) != before {
		t.Fatalf("without store photos must stay data URLs: %v", err)
	}
}

func TestDecisionImportKeyIgnoresSpacesAndCase(t *testing.T) {
	a := decisionImportKey("8301100000", "Замок висячий  / 巨形锁", "", "巨形锁")
	b := decisionImportKey("8301100000", "замок висячий / 巨形锁", "", "巨形锁")
	if a != b || a == decisionImportKey("8301600009", "Замок висячий / 巨形锁", "", "巨形锁") {
		t.Fatal("import key")
	}
}

// Тот же код и наименование, но другое фото (16 разных отвёрток «Отвертка / 螺丝刀») — разные записи.
func TestImportDuplicateComparesPhotos(t *testing.T) {
	first := []string{PhotoHash(encodeTestImage(t, 200, 150, true, false))}
	other := []string{PhotoHash(encodeTestImage(t, 200, 150, true, true))}
	saved := [][]string{first}
	if !importDuplicate(saved, first) {
		t.Fatal("same photo must be a duplicate")
	}
	if importDuplicate(saved, other) {
		t.Fatal("another photo must not be a duplicate")
	}
	if !importDuplicate(saved, nil) || !importDuplicate([][]string{nil}, other) {
		t.Fatal("without a photo on one side the name decides")
	}
	if importDuplicate(nil, first) {
		t.Fatal("nothing saved yet")
	}
}

func TestOptionalDecimalTextForPriceEdit(t *testing.T) {
	price, err := optionalDecimalText(" 0,5 ", "unitPriceUsd")
	if err != nil || price == nil || price.String() != "0.5" {
		t.Fatalf("price %v err %v", price, err)
	}
	// Пустая строка — цену стёрли.
	if price, err := optionalDecimalText("  ", "unitPriceUsd"); err != nil || price != nil {
		t.Fatalf("empty: %v %v", price, err)
	}
	for _, bad := range []string{"-1", "abc", "100000000"} {
		if _, err := optionalDecimalText(bad, "unitPriceUsd"); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
}
