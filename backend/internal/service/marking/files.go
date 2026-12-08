package marking

// Загруженные файлы: таблица файла в БД (marking_files) одним jsonb, исходный Excel — в хранилище (R2, marking/…).
// Разбор, проверка и выгрузка — те же Process, Check и Export, но по сохранённой таблице и сохранённому исходнику.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"image"
	"io"
	"log"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/decisions"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
)

// FileRepository — загруженные файлы в БД. Файла нет — repository.ErrNotFound.
type FileRepository interface {
	CreateMarkingFile(ctx context.Context, file *repository.MarkingFile) error
	SetMarkingFileSource(ctx context.Context, id int64, key string) error
	MarkingFiles(ctx context.Context, userID int64) ([]repository.MarkingFileSummary, error)
	MarkingFileOwner(ctx context.Context, id int64) (int64, error)
	MarkingFile(ctx context.Context, id int64) (repository.MarkingFile, error)
	MarkingFileCheckState(ctx context.Context, id int64) (repository.MarkingFile, error)
	SetMarkingFileClient(ctx context.Context, id int64, client string) error
	SaveMarkingTable(ctx context.Context, file *repository.MarkingFile, withRemarks bool) error
	ReplaceMarkingSheet(ctx context.Context, file *repository.MarkingFile) error
	SaveMarkingCheck(ctx context.Context, file *repository.MarkingFile) error
	MarkMarkingExported(ctx context.Context, id int64) error
	DeleteMarkingFile(ctx context.Context, id int64) error
}

// SourceStore — исходные Excel (photostore.Store): выключенное хранилище пишет "" без ошибки, читает и удаляет
// с ErrNotFound. MarkingSourceFile отдаёт исходник временным файлом, release его закрывает и удаляет.
type SourceStore interface {
	PutMarkingSource(ctx context.Context, id int64, fileName string, body io.Reader, size int64) (string, error)
	MarkingSourceFile(ctx context.Context, key string) (source io.ReaderAt, size int64, release func(), err error)
	DeleteMarkingSource(ctx context.Context, key string) error
}

// FileView — файл для страницы: поля Result на верхнем уровне JSON; AI — итог ИИ разбора (при повторном открытии —
// пустой); Check — последняя проверка (nil — не проверяли), в ней только неразобранные замечания; PhotoKinds —
// «Оценить по фото» включена и её модель настроена.
type FileView struct {
	ID int64 `json:"id"`
	*Result
	AI            AIStatus       `json:"ai"`
	Check         *CheckResponse `json:"check"`
	ExportedAt    *time.Time     `json:"exportedAt"`
	HasSource     bool           `json:"hasSource"`
	PhotoKinds    bool           `json:"photoKinds"`
	CreatedByName string         `json:"createdByName"`
	CreatedAt     time.Time      `json:"createdAt"`
}

// ConflictError — лист файла сменили, пока шла работа с прежним: ничего не записано (ответ 409 с Message).
type ConflictError struct{ Message string }

func (e *ConflictError) Error() string { return e.Message }

var errNoSource = &service.ValidationError{Field: "sheet", Message: "Исходный файл не сохранён: загрузите его заново"}

// CreateFile — разбор Excel (как Process) прямо из source (size байт), запись файла в БД, исходник — в хранилище
// потоком из того же source. Исходник не записался — файл всё равно создан, без исходника (причина — в журнал).
// Клиент обязателен и проверяется до разбора (разбор долгий и тратит ИИ).
func (s *Service) CreateFile(ctx context.Context, source io.ReaderAt, size int64, fileName, sheet, client string, userID int64) (*FileView, error) {
	client, err := normalizeClient(client)
	if err != nil {
		return nil, err
	}
	name := cleanText(fileName)
	parsed, err := s.Process(ctx, source, size, name, sheet)
	if err != nil {
		return nil, err
	}
	file := repository.MarkingFile{Name: name, Client: client, CreatedBy: &userID, Remarks: repository.JSON("[]"), CheckAI: repository.JSON("{}")}
	if err := s.applyRules(ctx, parsed.Rows); err != nil {
		return nil, err
	}
	if err := setTable(&file, parsed.Result); err != nil {
		return nil, err
	}
	if err := s.files.CreateMarkingFile(ctx, &file); err != nil {
		return nil, err
	}
	s.storeSource(ctx, file.ID, name, io.NewSectionReader(source, 0, size), size)
	view, err := s.File(ctx, file.ID)
	if err != nil {
		return nil, err
	}
	view.AI = parsed.AI
	return view, nil
}

// storeSource — исходник в хранилище и его ключ в БД; сбой — только в журнал: файл остаётся без исходника.
func (s *Service) storeSource(ctx context.Context, id int64, name string, body io.Reader, size int64) {
	key, err := s.sources.PutMarkingSource(ctx, id, name, body, size)
	if err != nil {
		log.Printf("marking file %d: source not stored: %v", id, err)
		return
	}
	if key == "" {
		return
	}
	if err := s.files.SetMarkingFileSource(ctx, id, key); err != nil {
		log.Printf("marking file %d: source key not saved: %v", id, err)
		s.deleteSource(ctx, id, key)
	}
}

// deleteSource — удалить исходник; хранилище выключено или объекта уже нет — не ошибка, иначе — в журнал (объект
// уберёт сборка мусора).
func (s *Service) deleteSource(ctx context.Context, id int64, key string) {
	if err := s.sources.DeleteMarkingSource(ctx, key); err != nil && !errors.Is(err, photostore.ErrNotFound) {
		log.Printf("marking file %d: delete source %s: %v", id, key, err)
	}
}

// cleanText — текст от клиента без пробелов по краям: не в UTF-8 (curl в Windows шлёт cp1251) и с нулевым байтом
// PostgreSQL не примет.
func cleanText(text string) string {
	return strings.TrimSpace(strings.ToValidUTF8(strings.ReplaceAll(text, "\x00", ""), ""))
}

// normalizeClient — клиент заказа: непустой, не длиннее 200 символов.
func normalizeClient(client string) (string, error) {
	client = cleanText(client)
	if client == "" {
		return "", &service.ValidationError{Field: "client", Message: "Укажите клиента"}
	}
	if len([]rune(client)) > 200 {
		return "", &service.ValidationError{Field: "client", Message: "Клиент не должен быть длиннее 200 символов"}
	}
	return client, nil
}

// SetClient — сменить клиента заказа; нет файла — repository.ErrNotFound.
func (s *Service) SetClient(ctx context.Context, id int64, client string) error {
	client, err := normalizeClient(client)
	if err != nil {
		return err
	}
	return s.files.SetMarkingFileClient(ctx, id, client)
}

// rowPrint — отпечаток строки: поля по порядку и их значения; статусы, подсказки и прочее в ячейке не входят. Пустая
// ячейка и ячейки нет — одно и то же. Ячейки, посчитанные правилом маркировок (ByRule), не входят: смена правила
// администратором строку не меняет; ручная правка такой ячейки (ByHuman) — входит.
func rowPrint(row Row) string {
	hash := fnv.New64a()
	for _, key := range slices.Sorted(maps.Keys(row.Cells)) {
		if cell := row.Cells[key]; cell.Value != "" && cell.By != ByRule {
			value := cell.Value
			hash.Write([]byte(key + "\x00" + value + "\x01"))
		}
	}
	return strconv.FormatUint(hash.Sum64(), 16)
}

// rowPrints — отпечатки строк по номеру строки файла (sourceRow строкой), для checked_rows.
func rowPrints(rows []Row) map[string]string {
	prints := make(map[string]string, len(rows))
	for _, row := range rows {
		prints[strconv.Itoa(row.SourceRow)] = rowPrint(row)
	}
	return prints
}

// checkPrints — отпечатки строк из checked_rows; NULL — nil (проверка до отпечатков или её не было).
func checkPrints(raw repository.JSON) (map[string]string, error) {
	var prints map[string]string
	if len(raw) == 0 {
		return nil, nil
	}
	return prints, json.Unmarshal(raw, &prints)
}

// checkedCount — строк, проверенных программой: проверку запускали (checked), в строке нет вопросов, её нет в
// неразобранных замечаниях и она не изменилась после проверки (отпечаток как в prints; prints nil — проверка была до
// отпечатков, это условие пропускается). rows — с ячейками правила (applyRules), как при сохранении.
func checkedCount(rows []Row, checked bool, prints map[string]string, remarks []Remark) int {
	if !checked {
		return 0
	}
	remarked := map[int]bool{}
	for _, remark := range remarks {
		for _, row := range remark.Rows {
			remarked[row] = true
		}
	}
	count := 0
next:
	for _, row := range rows {
		for _, cell := range row.Cells {
			if cell.Status == StatusAsk {
				continue next
			}
		}
		if remarked[row.SourceRow] || prints != nil && prints[strconv.Itoa(row.SourceRow)] != rowPrint(row) {
			continue
		}
		count++
	}
	return count
}

// setTable — листы, лист, строки и счётчики разобранной таблицы.
func setTable(file *repository.MarkingFile, result *Result) error {
	sheets, err := json.Marshal(result.Sheets)
	if err != nil {
		return err
	}
	file.Sheets, file.Sheet = sheets, result.Sheet
	return setRows(file, result.Rows)
}

// setRows — строки таблицы и счётчики: строк, строк без вопросов, ячеек-вопросов.
func setRows(file *repository.MarkingFile, rows []Row) error {
	if rows == nil {
		rows = []Row{}
	}
	table, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	file.TableRows, file.RowCount, file.ReadyCount, file.AskCount = table, len(rows), 0, 0
	for _, row := range rows {
		asks := 0
		for _, cell := range row.Cells {
			if cell.Status == StatusAsk {
				asks++
			}
		}
		file.AskCount += asks
		if asks == 0 {
			file.ReadyCount++
		}
	}
	return nil
}

// Files — список файлов сотрудника userID, новые сверху.
func (s *Service) Files(ctx context.Context, userID int64) ([]repository.MarkingFileSummary, error) {
	return s.files.MarkingFiles(ctx, userID)
}

// FileOwner — кто загрузил файл; файла нет или загрузивший неизвестен — repository.ErrNotFound.
func (s *Service) FileOwner(ctx context.Context, id int64) (int64, error) {
	return s.files.MarkingFileOwner(ctx, id)
}

// File — сохранённый файл; нет такого — repository.ErrNotFound.
func (s *Service) File(ctx context.Context, id int64) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	view := &FileView{
		ID: file.ID, Result: &Result{FileName: file.Name, Sheet: file.Sheet, Fields: Fields()}, AI: AIStatus{Used: []string{}},
		ExportedAt: file.ExportedAt, HasSource: file.SourceKey != "", CreatedByName: file.CreatedByName, CreatedAt: file.CreatedAt,
	}
	if err := json.Unmarshal(file.Sheets, &view.Sheets); err != nil {
		return nil, err
	}
	if view.Rows, err = fileRows(file); err != nil {
		return nil, err
	}
	// Правило — на лету: старые файлы получают его ячейки, изменённое правило действует без записи в БД.
	if err := s.applyRules(ctx, view.Rows); err != nil {
		return nil, err
	}
	if view.PhotoKinds, err = s.photoKindsReady(ctx); err != nil {
		return nil, err
	}
	if file.CheckedAt != nil {
		check := &CheckResponse{Remarks: []Remark{}, Checked: file.CheckCount, AI: AIStatus{Used: []string{}}}
		if err := json.Unmarshal(file.Remarks, &check.Remarks); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(file.CheckAI, &check.AI); err != nil {
			return nil, err
		}
		if check.AI.Used == nil {
			check.AI.Used = []string{}
		}
		view.Check = check
	}
	return view, nil
}

func fileRows(file repository.MarkingFile) ([]Row, error) {
	rows := []Row{}
	return rows, json.Unmarshal(file.TableRows, &rows)
}

// SaveFile — сохранить таблицу целиком (счётчики считает сервер), только если лист файла — sheet (иначе
// ConflictError); пустая таблица — только поверх пустой. remarks nil — замечания не трогать, иначе — заменить список
// неразобранных. Значения ячеек по спискам не проверяются: человек мог ввести своё. Ячейки правила маркировок
// пересчитываются; возвращает сохранённые строки.
func (s *Service) SaveFile(ctx context.Context, id int64, sheet string, rows []Row, remarks *[]Remark) ([]Row, error) {
	if err := validateRows(rows); err != nil {
		return nil, err
	}
	if rows == nil {
		rows = []Row{}
	}
	if err := s.applyRules(ctx, rows); err != nil {
		return nil, err
	}
	file := repository.MarkingFile{ID: id, Sheet: sheet}
	if err := setRows(&file, rows); err != nil {
		return nil, err
	}
	var list []Remark
	if remarks != nil {
		list = *remarks
		if list == nil {
			list = []Remark{}
		}
		for _, remark := range list {
			if !knownField(remark.Field) {
				return nil, &service.ValidationError{Field: "remarks", Message: "Неизвестное поле замечания «" + remark.Field + "»"}
			}
		}
		encoded, err := json.Marshal(list)
		if err != nil {
			return nil, err
		}
		file.Remarks, file.RemarkCount = encoded, len(list)
	}
	// Проверено программой — по сохраняемым строкам: правка строки после проверки сбрасывает её, возврат значения —
	// возвращает.
	state, err := s.files.MarkingFileCheckState(ctx, id)
	if err != nil {
		return nil, err
	}
	if remarks == nil {
		if err := json.Unmarshal(state.Remarks, &list); err != nil {
			return nil, err
		}
	}
	prints, err := checkPrints(state.CheckedRows)
	if err != nil {
		return nil, err
	}
	file.CheckedCount = checkedCount(rows, state.CheckedAt != nil, prints, list)
	err = s.files.SaveMarkingTable(ctx, &file, remarks != nil)
	switch {
	case errors.Is(err, repository.ErrMarkingSheetChanged):
		return nil, &ConflictError{Message: "Таблица относится к другому листу: обновите страницу"}
	case errors.Is(err, repository.ErrMarkingTableNotEmpty):
		return nil, &service.ValidationError{Field: "rows", Message: "Пустая таблица не сохраняется: в файле есть строки"}
	case err != nil:
		return nil, err
	}
	return rows, nil
}

// validateRows — не больше MaxRows строк; у каждой строки номер больше нуля и без повторов, все 15 полей сайта
// (ячейки markFields и полей правила — по желанию), у ячеек только известные поля и статусы ok, fixed, ai, ask.
func validateRows(rows []Row) error {
	if len(rows) > MaxRows {
		return &service.ValidationError{Field: "rows", Message: "Слишком много строк: больше 5000"}
	}
	seen, fields := make(map[int]bool, len(rows)), Fields()[:len(fieldOrder)] // заголовки списков — из Fields
	for _, row := range rows {
		if row.SourceRow <= 0 {
			return &service.ValidationError{Field: "rows", Message: "Номер строки файла должен быть больше нуля"}
		}
		if seen[row.SourceRow] {
			return &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Строка %d повторяется", row.SourceRow)}
		}
		seen[row.SourceRow] = true
		for _, field := range fields {
			if _, ok := row.Cells[field.Key]; !ok {
				return &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Строка %d: нет поля «%s»", row.SourceRow, field.Title)}
			}
		}
		for key, cell := range row.Cells {
			if !knownField(key) {
				return &service.ValidationError{Field: "rows", Message: "Неизвестное поле «" + key + "»"}
			}
			if !slices.Contains([]string{StatusOK, StatusFixed, StatusAI, StatusAsk}, cell.Status) {
				return &service.ValidationError{Field: "rows", Message: "Неизвестный статус ячейки «" + cell.Status + "»"}
			}
		}
	}
	return nil
}

func knownField(key string) bool {
	isKey := func(f Field) bool { return f.Key == key }
	return slices.ContainsFunc(fieldOrder, isKey) || slices.ContainsFunc(markFields, isKey) || slices.ContainsFunc(ruleFields, isKey)
}

// ChangeSheet — разобрать сохранённый исходник заново по другому листу (с ИИ, как при загрузке); проверка и
// отметка о выгрузке сбрасываются. Исходник не хранится — ошибка проверки.
func (s *Service) ChangeSheet(ctx context.Context, id int64, sheet string) (*FileView, error) {
	if strings.TrimSpace(sheet) == "" {
		return nil, &service.ValidationError{Field: "sheet", Message: "Выберите лист"}
	}
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if file.SourceKey == "" {
		return nil, errNoSource
	}
	source, size, release, err := s.sources.MarkingSourceFile(ctx, file.SourceKey)
	if errors.Is(err, photostore.ErrNotFound) {
		return nil, errNoSource
	}
	if err != nil {
		return nil, err
	}
	defer release()
	parsed, err := s.Process(ctx, source, size, file.Name, sheet)
	if err != nil {
		return nil, err
	}
	if err := s.applyRules(ctx, parsed.Rows); err != nil {
		return nil, err
	}
	if err := setTable(&file, parsed.Result); err != nil {
		return nil, err
	}
	if err := s.files.ReplaceMarkingSheet(ctx, &file); err != nil {
		return nil, err
	}
	view, err := s.File(ctx, id)
	if err != nil {
		return nil, err
	}
	view.AI = parsed.AI
	return view, nil
}

// CheckFile — проверка сохранённой таблицы (Check); фото — из сохранённого исходника, если он читается. Итог
// (замечания, сколько проверено, итог ИИ) сохраняется, только если лист файла тот же, что был прочитан перед
// проверкой: иначе замечания относятся к строкам прежнего листа — ConflictError, ничего не записано.
func (s *Service) CheckFile(ctx context.Context, id int64) (*CheckResponse, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	rows, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	var source io.ReaderAt
	var size int64
	if file.SourceKey != "" {
		// ponytail: исходник (до 200 МБ) скачивается во временный файл на каждую проверку, даже если фото не
		// понадобятся; скачивать по требованию, если трафик R2 или диск станут тесными.
		var release func()
		if source, size, release, err = s.sources.MarkingSourceFile(ctx, file.SourceKey); err == nil {
			defer release()
		} else {
			log.Printf("marking file %d: source not read, check without photos: %v", id, err)
		}
	}
	response, err := s.Check(ctx, rows, source, size, file.Name, file.Sheet)
	if err != nil {
		return nil, err
	}
	if file.Remarks, err = json.Marshal(response.Remarks); err != nil {
		return nil, err
	}
	if file.CheckAI, err = json.Marshal(response.AI); err != nil {
		return nil, err
	}
	file.RemarkCount, file.CheckCount = len(response.Remarks), response.Checked
	// Отпечатки — по строкам с ячейками правила, как их хеширует SaveFile; ApplyRules меняет строки на месте, поэтому —
	// по отдельной копии таблицы, проверка шла по сохранённым строкам.
	// ponytail: таблицу сохранили, пока шла проверка, — checked_count посчитан по строкам до проверки; выправится при
	// следующем сохранении.
	ruled, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	if err := s.applyRules(ctx, ruled); err != nil {
		return nil, err
	}
	prints := rowPrints(ruled)
	if file.CheckedRows, err = json.Marshal(prints); err != nil {
		return nil, err
	}
	file.CheckedCount = checkedCount(ruled, true, prints, response.Remarks)
	err = s.files.SaveMarkingCheck(ctx, &file)
	if errors.Is(err, repository.ErrMarkingSheetChanged) {
		return nil, &ConflictError{Message: "Лист сменили, пока шла проверка: запустите проверку ещё раз"}
	}
	if err != nil {
		return nil, err
	}
	return response, nil
}

// ExportFile — xlsx сохранённой таблицы (Export) и имя загруженного файла; ставит отметку о выгрузке.
func (s *Service) ExportFile(ctx context.Context, id int64) (string, *bytes.Buffer, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return "", nil, err
	}
	rows, err := fileRows(file)
	if err != nil {
		return "", nil, err
	}
	if err := s.applyRules(ctx, rows); err != nil {
		return "", nil, err
	}
	buffer, err := Export(rows)
	if err != nil {
		return "", nil, err
	}
	if err := s.files.MarkMarkingExported(ctx, id); err != nil {
		return "", nil, err
	}
	return file.Name, buffer, nil
}

// MarkExported — отметка о выгрузке (скопировали для сайта).
func (s *Service) MarkExported(ctx context.Context, id int64) error {
	return s.files.MarkMarkingExported(ctx, id)
}

// DeleteFile — удалить файл и его исходник; сбой удаления исходника — только в журнал.
func (s *Service) DeleteFile(ctx context.Context, id int64) error {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return err
	}
	if err := s.files.DeleteMarkingFile(ctx, id); err != nil {
		return err
	}
	if file.SourceKey != "" {
		s.deleteSource(ctx, id, file.SourceKey)
	}
	s.photoMu.Lock()
	s.photos = slices.DeleteFunc(s.photos, func(p *filePhotos) bool { return p.id == id })
	s.photoMu.Unlock()
	return nil
}

// Фото строк на странице файла: превью filePhotoThumb px по большей стороне и само фото по щелчку.
const (
	filePhotoThumb   = 96
	filePhotoQuality = 75
	filePhotoCache   = 3 // файлов в кэше
)

// filePhotos — фото строк листа файла (Photos по исходнику) и их превью: sourceRow строкой → data URL.
type filePhotos struct {
	id     int64
	sheet  string
	photos map[int][]byte
	thumbs map[string]string
}

// FileThumbs — превью фото строк сохранённого файла по текущему листу; нет файла — repository.ErrNotFound; нет
// исходника, фото или файл не читается — пусто без ошибки.
func (s *Service) FileThumbs(ctx context.Context, id int64) (map[string]string, error) {
	photos, err := s.filePhotos(ctx, id)
	if err != nil {
		return nil, err
	}
	return photos.thumbs, nil
}

// FilePhoto — фото строки sourceRow сохранённого файла (байты как в Excel); у строки фото нет — nil без ошибки.
func (s *Service) FilePhoto(ctx context.Context, id int64, sourceRow int) ([]byte, error) {
	photos, err := s.filePhotos(ctx, id)
	if err != nil {
		return nil, err
	}
	return photos.photos[sourceRow], nil
}

// filePhotos — фото файла из кэша или из исходника. Исходник не скачался (кроме «нет объекта») — пусто и в кэш не
// попадает: следующий запрос попробует снова.
// ponytail: кэш в памяти одного экземпляра backend, filePhotoCache файлов целиком (фото — почти весь вес Excel, до
// 3 × 200 МБ); ограничивать по байтам или держать на диске, если памяти станет мало.
func (s *Service) filePhotos(ctx context.Context, id int64) (*filePhotos, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	s.photoMu.Lock()
	for _, cached := range s.photos {
		if cached.id == id && cached.sheet == file.Sheet {
			s.photoMu.Unlock()
			return cached, nil
		}
	}
	s.photoMu.Unlock()

	loaded := &filePhotos{id: id, sheet: file.Sheet, thumbs: map[string]string{}}
	if file.SourceKey != "" {
		source, size, release, err := s.sources.MarkingSourceFile(ctx, file.SourceKey)
		if err != nil && !errors.Is(err, photostore.ErrNotFound) {
			log.Printf("marking file %d: source not read, no photos: %v", id, err)
			return loaded, nil
		}
		if err == nil {
			loaded.photos = Photos(source, size, file.Name, file.Sheet)
			release()
		}
	}
	for row, photo := range loaded.photos {
		// Огромную картинку не декодируем (память), как photoURLs: превью у строки нет, фото по щелчку — есть.
		config, _, err := image.DecodeConfig(bytes.NewReader(photo))
		if err != nil || int64(config.Width)*int64(config.Height) > photoMaxPixels {
			continue
		}
		if thumb := decisions.ImageThumb(photo, filePhotoThumb, filePhotoQuality); thumb != "" {
			loaded.thumbs[strconv.Itoa(row)] = thumb
		}
	}
	s.photoMu.Lock()
	defer s.photoMu.Unlock()
	s.photos = slices.DeleteFunc(s.photos, func(p *filePhotos) bool { return p.id == id })
	if len(s.photos) >= filePhotoCache {
		s.photos = slices.Delete(s.photos, 0, 1) // самый старый
	}
	s.photos = append(s.photos, loaded)
	return loaded, nil
}
