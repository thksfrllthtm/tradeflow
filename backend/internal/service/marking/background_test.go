package marking

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

// parseFiles — kindFiles с созданием заказа и записью итога фонового разбора, как условные UPDATE репозитория.
type parseFiles struct{ kindFiles }

func (r *parseFiles) CreateMarkingFile(_ context.Context, file *repository.MarkingFile) error {
	file.ID = 1
	r.file = *file
	return nil
}

// UserByID — импортёр 2: клиент выбирает его импортёром заказа.
func (r *parseFiles) UserByID(_ context.Context, id int64) (repository.User, error) {
	if id != 2 {
		return repository.User{}, repository.ErrNotFound
	}
	return repository.User{ID: id, Role: repository.RoleImporter}, nil
}

func (r *parseFiles) FinishMarkingParse(_ context.Context, in *repository.MarkingFile) error {
	if r.file.Parsing {
		r.file.TableRows, r.file.RowCount, r.file.ReadyCount, r.file.AskCount = in.TableRows, in.RowCount, in.ReadyCount, in.AskCount
		r.file.CheckAI, r.file.Parsing = in.CheckAI, false
	}
	return nil
}

func (r *parseFiles) StopMarkingParsing(context.Context, int64) error {
	r.file.Parsing = false
	return nil
}

// panicModel — модель, на которой разбор падает.
type panicModel struct{ *fakeModel }

func (panicModel) Configured() bool { panic("сбой модели") }

// Создание заказа: ответ — сразу, с вопросами вместо нерешённого и parsing; ИИ — потом, в фоне, и видит нерешённое
// словарём и фото из копии исходника (сам он после ответа закрыт). Итог записан, если заказ всё ещё разбирается; сбой
// настроек или panic — parsing снят, вопросы остались. Временный файл удалён всегда.
func TestCreateFileBackground(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name   string
		change func(repo *memoryRepository, files *parseFiles) // между ответом и фоном
		panics bool
		want   string // вид первой строки: значение|статус|by
		used   int
	}{
		{"ИИ решил", nil, false, "Кроссовки|ai|vision · фото", 1},
		{"настройки не прочитались", func(repo *memoryRepository, _ *parseFiles) { repo.err = errors.New("нет БД") }, false, "|ask|", 0},
		{"panic", nil, true, "|ask|", 0},
		{"флаг снял перезапуск", func(_ *memoryRepository, files *parseFiles) { files.file.Parsing = false }, false, "|ask|", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("TMP", dir)
			t.Setenv("TMPDIR", dir)
			vision := &fakeModel{name: "vision", configured: true, vision: true, photo: photoReply("Кроссовки", true),
				check: func([]checkItem) (string, error) { return kindUnsure, nil }}
			repo, files := &memoryRepository{}, &parseFiles{}
			panics := false
			svc := NewService(repo, files, photostore.NewFailing(errors.New("нет R2")), func(first bool, _ string) SlotModel {
				switch {
				case panics:
					return panicModel{vision}
				case first:
					return &fakeModel{name: "slot"}
				}
				return vision
			})
			var background func()
			svc.Background = func(run func()) { background = run }
			data := photoBook(t, kindBook, map[string][]byte{"K2": tinyPNG(t, blue, 3, 2)})
			view, err := svc.CreateFile(ctx, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "", 1, repository.RoleClient, 0, 2)
			if err != nil {
				t.Fatal(err)
			}
			if cell := view.Rows[0].Cells["kind"]; !view.Parsing || cell.Status != StatusAsk || cell.Note != "ИИ не ответил" || len(view.AI.Used) != 0 {
				t.Errorf("сразу после создания: parsing %v, вид %+v, ai %+v", view.Parsing, cell, view.AI)
			}
			if strings.Contains(string(files.file.TableRows), `"`+StatusPending+`"`) {
				t.Errorf("в БД нерешённые ячейки: %s", files.file.TableRows)
			}
			clear(data) // исходника после ответа нет
			if tc.change != nil {
				tc.change(repo, files)
			}
			panics = tc.panics
			background()
			repo.err, panics = nil, false
			if view, err = svc.File(ctx, 1); err != nil {
				t.Fatal(err)
			}
			cell := view.Rows[0].Cells["kind"]
			if got := cell.Value + "|" + cell.Status + "|" + cell.By; view.Parsing || got != tc.want || len(view.AI.Used) != tc.used || view.AI.Used == nil {
				t.Errorf("после фона: parsing %v, вид %s, ждали %s, ai %+v", view.Parsing, got, tc.want, view.AI)
			}
			if left, err := os.ReadDir(dir); err != nil || len(left) != 0 {
				t.Errorf("временные файлы: %v %v", left, err)
			}
			if len(svc.parseSlots) != 0 {
				t.Error("место фонового разбора не освобождено")
			}
		})
	}
}

// countFiles — parseFiles, где считается только, сколько фоновых разборов записало итог.
type countFiles struct {
	parseFiles
	finished atomic.Int32
}

func (r *countFiles) FinishMarkingParse(context.Context, *repository.MarkingFile) error {
	r.finished.Add(1)
	return nil
}

// Три заказа подряд: создание не ждёт ИИ, разбираются сразу только два, третий — когда место освободилось.
func TestBackgroundParsesLimit(t *testing.T) {
	data := photoBook(t, kindBook, nil)
	synctest.Test(t, func(t *testing.T) {
		var asking atomic.Int32
		gate := make(chan struct{})
		model := &fakeModel{name: "slow", configured: true, check: func([]checkItem) (string, error) {
			asking.Add(1)
			defer asking.Add(-1)
			<-gate
			return kindUnsure, nil
		}}
		files := &countFiles{}
		svc := NewService(&memoryRepository{}, files, photostore.NewFailing(errors.New("нет R2")), func(first bool, _ string) SlotModel {
			if first {
				return model
			}
			return &fakeModel{name: "off"}
		})
		for range 3 {
			if _, err := svc.CreateFile(t.Context(), bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "", 1, repository.RoleClient, 0, 2); err != nil {
				t.Fatal(err)
			}
		}
		synctest.Wait()
		asked := asking.Load() // на заказ — несколько запросов сразу, у всех заказов поровну
		if files.finished.Load() != 0 {
			t.Errorf("закончено %d до ответа ИИ", files.finished.Load())
		}
		close(gate)
		synctest.Wait()
		if files.finished.Load() != 3 || len(svc.parseSlots) != 0 {
			t.Errorf("закончено %d из 3, занято мест %d", files.finished.Load(), len(svc.parseSlots))
		}
		if total := int32(model.checkCalls); asked == 0 || asked*3 != total*2 {
			t.Errorf("запросов сразу %d, всего за три заказа %d: ждали запросы ровно двух заказов", asked, total)
		}
	})
}

// closingTab — запрос отменяют сразу после создания заказа (закрыли вкладку); хранилище помнит, был ли его контекст жив.
type closingTab struct {
	parseFiles
	SourceStore
	cancel context.CancelFunc
	put    error
	limit  bool
}

func (r *closingTab) CreateMarkingFile(ctx context.Context, file *repository.MarkingFile) error {
	defer r.cancel()
	return r.parseFiles.CreateMarkingFile(ctx, file)
}

func (r *closingTab) PutMarkingSource(ctx context.Context, _ int64, _ string, _ io.Reader, _ int64) (string, error) {
	_, r.limit = ctx.Deadline()
	r.put = ctx.Err()
	return "marking/1", r.put
}

func (r *closingTab) SetMarkingFileSource(ctx context.Context, _ int64, key string) error {
	r.file.SourceKey = key
	return ctx.Err()
}

// Вкладку закрыли сразу после записи заказа — исходник всё равно сохранён, со своим сроком.
func TestCreateFileSourceSurvivesCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	store := &closingTab{cancel: cancel}
	svc := NewService(&memoryRepository{}, store, store, slotSource(&fakeModel{name: "first"}, &fakeModel{name: "second"}, nil))
	svc.Background = func(run func()) { run() }
	data := buildBook(t, serviceBook)
	_, _ = svc.CreateFile(ctx, bytes.NewReader(data), int64(len(data)), "заказ.xlsx", "", 1, repository.RoleClient, 0, 2)
	if store.put != nil || !store.limit || store.file.SourceKey != "marking/1" || store.file.Parsing {
		t.Errorf("хранилище: %v, срок %v, ключ %q, parsing %v", store.put, store.limit, store.file.SourceKey, store.file.Parsing)
	}
}
