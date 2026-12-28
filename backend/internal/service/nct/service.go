package nct

// Сервис модуля «Регистрация в НКТ»: партия из инвойса → поля заявок → подбор ОКТРУ → правка и
// подтверждение → отправка (черновик → модерация) → опрос статусов в фоне → NTIN.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
)

const settingsKey = "nct.settings"

// Ranker — модель для выбора ОКТРУ из кандидатов (основная модель агента ТН ВЭД; в тестах — сценарий).
type Ranker interface {
	ModelConfigured() bool
	AskJSON(ctx context.Context, system, user string) (string, error)
}

// store — то, что отправке и опросу нужно от базы (в тестах — память процесса).
type store interface {
	NCTBatch(ctx context.Context, id int64) (repository.NCTBatch, error)
	NCTRow(ctx context.Context, id int64) (repository.NCTRow, error)
	ClaimNCTRow(ctx context.Context, id int64) (bool, error)
	ReleaseNCTRow(ctx context.Context, id int64, message string) (bool, error)
	RecreateNCTRow(ctx context.Context, id int64) (bool, error)
	DetachNCTRequest(ctx context.Context, id, requestID int64) (bool, error)
	SaveNCTRequestID(ctx context.Context, id, requestID int64) error
	SetNCTRowError(ctx context.Context, id int64, message string) error
	SaveNCTRowState(ctx context.Context, row repository.NCTRow, comment string) error
	SetNCTRowsFields(ctx context.Context, batchID int64, ids []int64, set repository.JSON) (int64, error)
	NCTDictionaryLookup(ctx context.Context, dictionary, value string) (repository.NCTDictionaryItem, error)
	Setting(ctx context.Context, key string) (string, error)
}

type Service struct {
	db         *repository.Repository
	store      store
	clients    map[string]*Client // компания → клиент с её ключом
	ranker     Ranker
	baseURL    string
	pollEvery  time.Duration
	pollKick   chan struct{}
	oktruKick  chan struct{}
	background context.Context
}

func NewService(db *repository.Repository, clients map[string]*Client, baseURL string, ranker Ranker, pollEvery time.Duration) *Service {
	return &Service{
		db: db, store: db, clients: clients, ranker: ranker, baseURL: baseURL, pollEvery: pollEvery,
		pollKick: make(chan struct{}, 1), oktruKick: make(chan struct{}, 1), background: context.Background(),
	}
}

// Start — фоновые задачи: подбор ОКТРУ (и продолжение прерванного перезапуском) и опрос статусов раз в
// pollEvery. Render засыпает без запросов — тогда опрос стоит; страница партии просит опрос при открытии.
func (s *Service) Start(ctx context.Context) {
	s.background = ctx
	s.fixLookalikes(ctx)
	go s.oktruWorker(ctx)
	go s.pollWorker(ctx)
	kick(s.oktruKick)
	kick(s.pollKick)
}

func kick(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

type StatusView struct {
	Configured   bool             `json:"configured"`
	Companies    []string         `json:"companies"` // компании с ключом НКТ, по алфавиту
	BaseURL      string           `json:"baseUrl"`
	AIConfigured bool             `json:"aiConfigured"`
	Dictionaries map[string]int64 `json:"dictionaries"`
}

func (s *Service) Status(ctx context.Context) (StatusView, error) {
	counts, err := s.db.NCTDictionaryCounts(ctx)
	return StatusView{
		Configured: len(s.clients) > 0, Companies: s.companies(), BaseURL: s.baseURL, AIConfigured: s.ranker != nil && s.ranker.ModelConfigured(), Dictionaries: counts,
	}, err
}

func (s *Service) Settings(ctx context.Context) (Settings, error) {
	return loadSettings(ctx, s.store)
}

func loadSettings(ctx context.Context, st store) (Settings, error) {
	settings := DefaultSettings()
	value, err := st.Setting(ctx, settingsKey)
	if err != nil || value == "" {
		return settings, err
	}
	var saved Settings
	if err := json.Unmarshal([]byte(value), &saved); err != nil {
		return settings, nil
	}
	if strings.TrimSpace(saved.MeasureUnit) != "" {
		settings.MeasureUnit = strings.TrimSpace(saved.MeasureUnit)
	}
	settings.Units = withUnit(saved.Units, settings.MeasureUnit)
	settings.AutoDuplicateThreshold = saved.AutoDuplicateThreshold
	return settings, nil
}

func (s *Service) SaveSettings(ctx context.Context, settings Settings, userID int64) (Settings, error) {
	settings, err := s.checkSettings(ctx, settings)
	if err != nil {
		return settings, err
	}
	data, _ := json.Marshal(settings)
	return settings, s.db.SaveSetting(ctx, settingsKey, string(data), userID)
}

// withUnit — список единиц с unit (в конце, если его не было); пустой список — только unit.
func withUnit(units []string, unit string) []string {
	for _, item := range units {
		if strings.EqualFold(item, unit) {
			return units
		}
	}
	return append(append([]string{}, units...), unit)
}

// checkSettings — настройки к сохранению: единицы — из справочника его написанием, без пустых и повторов.
func (s *Service) checkSettings(ctx context.Context, settings Settings) (Settings, error) {
	unit, err := s.measureUnit(ctx, settings.MeasureUnit)
	if err != nil {
		return settings, err
	}
	settings.MeasureUnit = unit
	units := []string{}
	for _, item := range settings.Units {
		if strings.TrimSpace(item) == "" {
			continue
		}
		name, err := s.measureUnit(ctx, item)
		if err != nil {
			return settings, err
		}
		units = withUnit(units, name)
	}
	settings.Units = withUnit(units, unit)
	if settings.AutoDuplicateThreshold < 0 || settings.AutoDuplicateThreshold > 100 {
		return settings, &service.ValidationError{Field: "autoDuplicateThreshold", Message: "Порог — от 0 до 100 %"}
	}
	return settings, nil
}

// MeasureUnits — единицы справочника НКТ с кодами (выбор единиц компании в настройках).
func (s *Service) MeasureUnits(ctx context.Context) ([]repository.NCTDictionaryItem, error) {
	return s.db.NCTDictionaryUnique(ctx, "measure_unit")
}

// Countries — страны справочника НКТ по алфавиту: выпадающий список в колонке «Страна».
func (s *Service) Countries(ctx context.Context) ([]repository.NCTDictionaryItem, error) {
	return s.db.NCTDictionaryUnique(ctx, "country")
}

// measureUnit — единица из справочника НКТ (по названию без учёта регистра или по коду) его написанием.
func (s *Service) measureUnit(ctx context.Context, value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", &service.ValidationError{Field: "measureUnit", Message: "Укажите единицу измерения"}
	}
	item, err := s.store.NCTDictionaryLookup(ctx, "measure_unit", value)
	if errors.Is(err, repository.ErrNotFound) {
		return "", &service.ValidationError{Field: "measureUnit", Message: fmt.Sprintf("Единицы «%s» нет в справочнике НКТ (если справочники не загружены — загрузите шаблон НКТ)", value)}
	}
	if err != nil {
		return "", err
	}
	return item.NameRu, nil
}

// CreateBatch — партия из инвойса: одна строка инвойса = одна строка партии (заявка). Название инвойса и компания
// (одна из тех, у кого есть ключ НКТ) — обязательно.
func (s *Service) CreateBatch(ctx context.Context, userID int64, company, invoiceNumber, filename string, data []byte, mapping Mapping) (int64, error) {
	invoiceNumber, company, err := s.checkBatchInput(invoiceNumber, company)
	if err != nil {
		return 0, err
	}
	// Названия инвойсов не повторяются (без учёта регистра), в том числе у разных компаний: партии различают по ним.
	// ponytail: проверка в коде, а не уникальным индексом — в базе уже есть одинаковые названия (357-72), индекс
	// сломал бы миграцию; две одновременные загрузки с одним названием пройдут обе.
	if taken, err := s.db.NCTInvoiceNumberTaken(ctx, invoiceNumber); err != nil {
		return 0, err
	} else if taken {
		return 0, &service.ValidationError{Field: "invoiceNumber", Message: fmt.Sprintf("Партия с названием «%s» уже есть — назовите инвойс иначе", invoiceNumber)}
	}
	source, err := ReadInvoice(data, mapping)
	if err != nil {
		return 0, err
	}
	settings, err := s.Settings(ctx)
	if err != nil {
		return 0, err
	}
	unitCode := s.unitCode(ctx, settings.MeasureUnit)
	rows := make([]repository.NCTRow, 0, len(source))
	for _, item := range source {
		sourceJSON, _ := json.Marshal(item.InvoiceRow)
		fieldsJSON, _ := json.Marshal(BuildFields(item.InvoiceRow, settings, unitCode))
		rows = append(rows, repository.NCTRow{
			SourceRow: item.Row, Source: sourceJSON, Fields: fieldsJSON,
			OKTRUCandidates: repository.JSON("[]"), StatusDetail: repository.JSON("{}"), Duplicates: repository.JSON("[]"),
		})
	}
	// Имя файла приходит от клиента: не в UTF-8 (curl в Windows шлёт cp1251) PostgreSQL не примет.
	name := strings.TrimSpace(strings.ToValidUTF8(strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename)), ""))
	if len([]rune(name)) > 200 {
		name = string([]rune(name)[:200])
	}
	if name == "" {
		name = "Инвойс"
	}
	batch := repository.NCTBatch{Name: name, Company: company, InvoiceNumber: invoiceNumber, Shoes: mapping.Shoes, CreatedBy: &userID}
	if err := s.db.CreateNCTBatch(ctx, &batch, rows); err != nil {
		return 0, err
	}
	kick(s.oktruKick)
	return batch.ID, nil
}

func (s *Service) unitCode(ctx context.Context, unit string) string {
	item, err := s.store.NCTDictionaryLookup(ctx, "measure_unit", unit)
	if err != nil {
		return ""
	}
	return item.Code
}

func (s *Service) Batches(ctx context.Context) ([]repository.NCTBatchSummary, error) {
	return s.db.NCTBatches(ctx)
}

type RowView struct {
	ID              int64           `json:"id"`
	SourceRow       int             `json:"sourceRow"`
	Source          InvoiceRow      `json:"source"`
	Fields          Fields          `json:"fields"`
	OKTRUCandidates json.RawMessage `json:"oktruCandidates"`
	OKTRUState      string          `json:"oktruState"`
	OKTRUConfirmed  bool            `json:"oktruConfirmed"`
	OKTRUName       string          `json:"oktruName"`
	RequestID       *int64          `json:"requestId"`
	Status          string          `json:"status"`
	NTIN            string          `json:"ntin"`
	ProductURL      string          `json:"productUrl"`
	StatusDetail    json.RawMessage `json:"statusDetail"`
	Duplicates      json.RawMessage `json:"duplicates"`
	Error           string          `json:"error"`
	UpdatedAt       time.Time       `json:"updatedAt"`
}

type BatchView struct {
	ID            int64                         `json:"id"`
	Name          string                        `json:"name"`
	Company       string                        `json:"company"`
	InvoiceNumber string                        `json:"invoiceNumber"`
	CreatedAt     time.Time                     `json:"createdAt"`
	CreatedByName string                        `json:"createdByName"`
	Rows          []RowView                     `json:"rows"`
	History       []repository.NCTStatusHistory `json:"history"`
}

func (s *Service) Batch(ctx context.Context, id int64) (BatchView, error) {
	batch, err := s.db.NCTBatch(ctx, id)
	if err != nil {
		return BatchView{}, err
	}
	rows, err := s.db.NCTRows(ctx, id)
	if err != nil {
		return BatchView{}, err
	}
	history, err := s.db.NCTHistory(ctx, id)
	if err != nil {
		return BatchView{}, err
	}
	views := make([]RowView, len(rows))
	codes := []string{}
	for i, row := range rows {
		views[i] = rowView(row)
		if views[i].Fields.OKTRU != "" {
			codes = append(codes, views[i].Fields.OKTRU)
		}
	}
	names := map[string]string{}
	if len(codes) > 0 {
		items, err := s.db.NCTDictionaryItems(ctx, "oktru", codes)
		if err != nil {
			return BatchView{}, err
		}
		for _, item := range items {
			names[item.Code] = item.NameRu
		}
	}
	for i := range views {
		views[i].OKTRUName = names[views[i].Fields.OKTRU]
	}
	return BatchView{ID: batch.ID, Name: batch.Name, Company: batch.Company, InvoiceNumber: batch.InvoiceNumber, CreatedAt: batch.CreatedAt, CreatedByName: batch.CreatedByName, Rows: views, History: history}, nil
}

func rowView(row repository.NCTRow) RowView {
	view := RowView{
		ID: row.ID, SourceRow: row.SourceRow, OKTRUCandidates: rawOr(row.OKTRUCandidates, "[]"), OKTRUState: row.OKTRUState,
		OKTRUConfirmed: row.OKTRUConfirmed, RequestID: row.RequestID, Status: row.Status, NTIN: row.NTIN, ProductURL: row.ProductURL,
		StatusDetail: statusDetailView(rawOr(row.StatusDetail, "{}")), Duplicates: rawOr(row.Duplicates, "[]"), Error: legacyMessage(row.Error), UpdatedAt: row.UpdatedAt,
	}
	// НКТ отклоняет заявку, если такая карточка уже есть, и в том же ответе отдаёт её NTIN (заявки 50533492 и
	// 50533546, 2026-11-17: одинаковые строки инвойса, карточка создана по первой). Сотруднику это не отказ:
	// NTIN получен — в таблице и в отчёте строка «Выбран существующий». В базе статус остаётся как у НКТ.
	if view.Status == "rejected" && view.NTIN != "" {
		view.Status = "existingProductSelected"
	}
	_ = json.Unmarshal(row.Source, &view.Source)
	_ = json.Unmarshal(row.Fields, &view.Fields)
	return view
}

func rawOr(value repository.JSON, fallback string) json.RawMessage {
	if len(value) == 0 || string(value) == "null" {
		return json.RawMessage(fallback)
	}
	return json.RawMessage(value)
}

// DeleteBatch — удаление партии из программы (заявки и карточки в НКТ остаются). Партию, из которой уже отправлены
// заявки, удаляет только администратор: вместе с ней пропадают номера заявок и NTIN.
func (s *Service) DeleteBatch(ctx context.Context, id int64, admin bool) error {
	if _, err := s.db.NCTBatch(ctx, id); err != nil {
		return err
	}
	deleted, err := s.db.DeleteNCTBatch(ctx, id, admin)
	if err == nil && !deleted {
		return &service.ValidationError{Message: "Из партии уже отправлены заявки в НКТ — удалить её может только администратор: вместе с ней пропадут номера заявок и NTIN"}
	}
	return err
}

// UpdateRow — правка полей строки. Смена единицы меняет quantity на её код. confirmed с ОКТРУ — выбор
// подтверждён: запоминается для такого же наименования и кода ТН ВЭД.
func (s *Service) UpdateRow(ctx context.Context, id int64, fields Fields, confirmed bool, userID int64) (RowView, error) {
	row, err := s.db.NCTRow(ctx, id)
	if err != nil {
		return RowView{}, err
	}
	var previous Fields
	_ = json.Unmarshal(row.Fields, &previous)
	fields = trimFields(fields)
	if fields.MeasureUnit != previous.MeasureUnit {
		item, err := s.store.NCTDictionaryLookup(ctx, "measure_unit", fields.MeasureUnit)
		if err != nil {
			return RowView{}, &service.ValidationError{Field: "measure_unit", Message: fmt.Sprintf("Единицы «%s» нет в справочнике НКТ", fields.MeasureUnit)}
		}
		fields.MeasureUnit, fields.Quantity = item.NameRu, item.Code
	}
	// Страна — сразу по справочнику НКТ (название без учёта регистра или код: «китай», «CN» → «Китай»): опечатка
	// видна при вводе, а не отказом при отправке.
	if fields.Country != previous.Country && fields.Country != "" {
		item, err := s.store.NCTDictionaryLookup(ctx, "country", fields.Country)
		if err != nil {
			return RowView{}, &service.ValidationError{Field: "country", Message: fmt.Sprintf("Страны «%s» нет в справочнике НКТ — впишите как в справочнике, например «Китай»", fields.Country)}
		}
		fields.Country = item.NameRu
	}
	if fields.GTIN != previous.GTIN && fields.GTIN != "" && !gtinPattern.MatchString(fields.GTIN) {
		return RowView{}, &service.ValidationError{Field: "gtin", Message: gtinMessage}
	}
	if fields.OKTRU == "" {
		confirmed = false
	}
	if confirmed {
		if _, err := s.store.NCTDictionaryLookup(ctx, "oktru", fields.OKTRU); err != nil {
			return RowView{}, &service.ValidationError{Field: "oktru", Message: fmt.Sprintf("ОКТРУ %s нет в справочнике", fields.OKTRU)}
		}
	}
	data, _ := json.Marshal(fields)
	updated, err := s.db.UpdateNCTRowFields(ctx, id, data, confirmed)
	if err != nil {
		return RowView{}, err
	}
	if !updated {
		return RowView{}, &service.ValidationError{Message: "Сейчас заявку изменить нельзя: НКТ принимает правки в статусах «Новая», «На доработке» и «Отозвано»"}
	}
	if confirmed {
		var source InvoiceRow
		_ = json.Unmarshal(row.Source, &source)
		if err := s.db.SaveNCTOKTRUChoice(ctx, NameKey(source.Name), fields.TNVED, fields.OKTRU, userID); err != nil {
			return RowView{}, err
		}
		if err := s.confirmSameRows(ctx, row, NameKey(source.Name), fields.TNVED, fields.OKTRU); err != nil {
			return RowView{}, err
		}
	}
	row, err = s.db.NCTRow(ctx, id)
	return rowView(row), err
}

// SetRowsField — «Изменить для всех»: страна или единица сразу во многих строках партии одним запросом. ids — выбранные
// флажками строки, пусто — все строки партии; строки чужой партии не меняются. Значение ищется в справочнике один
// раз, как в UpdateRow (страна — по названию без учёта регистра или коду; единица — и её код в quantity); меняются
// только строки, которые можно править и где значение другое, подтверждение ОКТРУ остаётся. Возвращает число строк.
func (s *Service) SetRowsField(ctx context.Context, batchID int64, ids []int64, field, value string) (int64, error) {
	if _, err := s.store.NCTBatch(ctx, batchID); err != nil {
		return 0, err
	}
	value = strings.TrimSpace(value)
	var set map[string]string
	switch field {
	case "country":
		item, err := s.store.NCTDictionaryLookup(ctx, "country", value)
		if err != nil {
			return 0, &service.ValidationError{Field: "country", Message: fmt.Sprintf("Страны «%s» нет в справочнике НКТ — впишите как в справочнике, например «Китай»", value)}
		}
		set = map[string]string{"country": item.NameRu}
	case "measure_unit":
		item, err := s.store.NCTDictionaryLookup(ctx, "measure_unit", value)
		if err != nil {
			return 0, &service.ValidationError{Field: "measure_unit", Message: fmt.Sprintf("Единицы «%s» нет в справочнике НКТ", value)}
		}
		set = map[string]string{"measure_unit": item.NameRu, "quantity": item.Code}
	default:
		return 0, &service.ValidationError{Field: "field", Message: "Для всех строк меняются только страна и единица"}
	}
	data, _ := json.Marshal(set)
	return s.store.SetNCTRowsFields(ctx, batchID, ids, data)
}

// confirmSameRows — тот же ОКТРУ в неотправленные строки партии с тем же наименованием и ТН ВЭД, где выбор
// ещё не подтверждён (подтверждённый вручную другой код не трогаем).
func (s *Service) confirmSameRows(ctx context.Context, confirmed repository.NCTRow, nameKey, tnved, oktru string) error {
	rows, err := s.db.NCTRows(ctx, confirmed.BatchID)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.ID == confirmed.ID || row.OKTRUConfirmed || row.Status != "draft" {
			continue
		}
		var source InvoiceRow
		var fields Fields
		_ = json.Unmarshal(row.Source, &source)
		_ = json.Unmarshal(row.Fields, &fields)
		if NameKey(source.Name) != nameKey || fields.TNVED != tnved {
			continue
		}
		fields.OKTRU = oktru
		data, _ := json.Marshal(fields)
		if _, err := s.db.UpdateNCTRowFields(ctx, row.ID, data, true); err != nil {
			return err
		}
	}
	return nil
}

// ConfirmRows — подтвердить предложенный ОКТРУ у выбранных строк (без ОКТРУ и уже подтверждённые пропускаются).
func (s *Service) ConfirmRows(ctx context.Context, ids []int64, userID int64) (int, error) {
	count := 0
	for _, id := range ids {
		row, err := s.db.NCTRow(ctx, id)
		if err != nil {
			return count, err
		}
		var fields Fields
		_ = json.Unmarshal(row.Fields, &fields)
		if row.OKTRUConfirmed || fields.OKTRU == "" || row.Status != "draft" {
			continue
		}
		if _, err := s.UpdateRow(ctx, id, fields, true, userID); err != nil {
			return count, err
		}
		count++
	}
	return count, nil
}

// trimFields — пробелы по краям; в наименованиях и производителе — без кириллических двойников в латинице
// (сотрудник мог снова вставить текст из инвойса).
func trimFields(f Fields) Fields {
	for _, value := range []*string{&f.OKTRU, &f.NameRu, &f.NameKk, &f.ShortNameRu, &f.Country, &f.MeasureUnit, &f.Quantity, &f.TNVED, &f.Manufacturer, &f.GTIN} {
		*value = strings.TrimSpace(*value)
	}
	return latinizeFields(f)
}

func latinizeFields(f Fields) Fields {
	f.NameRu, f.NameKk, f.ShortNameRu, f.Manufacturer = Latinize(f.NameRu), Latinize(f.NameKk), Latinize(f.ShortNameRu), Latinize(f.Manufacturer)
	return f
}

// fixLookalikes — чистка строк, созданных до Latinize (2026-11-12): кириллические двойники в латинице у строк,
// которые ещё можно править. Идёт до фоновых задач, чтобы подбор ОКТРУ не записал поля поверх.
// ponytail: проверяет все правимые строки при каждом запуске (повтор ничего не меняет); убрать, когда старых
// партий не останется.
func (s *Service) fixLookalikes(ctx context.Context) {
	rows, err := s.db.NCTEditableRows(ctx)
	if err != nil {
		log.Printf("nct: чистка двойников: %v", err)
		return
	}
	fixed := 0
	for _, row := range rows {
		var fields Fields
		if json.Unmarshal(row.Fields, &fields) != nil {
			continue
		}
		clean := latinizeFields(fields)
		if clean == fields {
			continue
		}
		data, _ := json.Marshal(clean)
		if _, err := s.db.UpdateNCTRowFields(ctx, row.ID, data, row.OKTRUConfirmed); err != nil {
			log.Printf("nct: чистка двойников, строка %d: %v", row.ID, err)
			continue
		}
		fixed++
	}
	if fixed > 0 {
		log.Printf("nct: кириллические двойники в латинице исправлены в %d строках", fixed)
	}
}

// NameKey — ключ запомненного выбора ОКТРУ: русская часть наименования без регистра и лишних пробелов.
func NameKey(name string) string {
	return strings.ToLower(strings.Join(strings.Fields(RussianName(name)), " "))
}

// Send отправляет строки в фоне (по одной, с троттлингом клиента); итог — в строках партии.
func (s *Service) Send(ctx context.Context, rowIDs []int64) error {
	if len(s.clients) == 0 {
		return ErrNotConfigured
	}
	if len(rowIDs) == 0 {
		return &service.ValidationError{Field: "rowIds", Message: "Выберите строки для отправки"}
	}
	go func() {
		s.sendRows(s.background, rowIDs)
		kick(s.pollKick)
	}()
	return nil
}

// sendRows — отправка по порядку; строки с одинаковым наименованием — группой на месте первой из них: сначала
// черновики всех, затем все подряд на модерацию. НКТ заводит карточку секунд через десять после модерации и с этого
// момента отклоняет такую же заявку, отдавая NTIN существующей карточки (2026-11-17, шуруповёрт: строки 19, 22, 50).
// Пока карточки нет, каждая строка получает свою карточку и свой NTIN — так решено (одна строка инвойса — один NTIN).
// ponytail: без гарантии — при большой группе или медленном НКТ хвост группы получит NTIN первой карточки;
// надёжно — только разные наименования (модель или артикул в наименовании).
func (s *Service) sendRows(ctx context.Context, rowIDs []int64) {
	type prepared struct {
		id, requestID int64
		client        *Client
	}
	for _, group := range s.sameNameGroups(ctx, rowIDs) {
		ready := make([]prepared, 0, len(group))
		for _, id := range group {
			client, requestID, err := s.prepareRow(ctx, id)
			if err != nil {
				log.Printf("nct: send row %d: %v", id, err)
			} else if client != nil {
				ready = append(ready, prepared{id: id, requestID: requestID, client: client})
			}
		}
		for _, item := range ready {
			if err := s.moderateRow(ctx, item.id, item.client, item.requestID); err != nil {
				log.Printf("nct: send row %d: %v", item.id, err)
			}
		}
	}
}

// sameNameGroups — строки в порядке отправки; с одинаковым name_ru (без регистра и пробелов по краям) — в одной
// группе на месте первой. Строка, которая не прочиталась или без наименования, — сама по себе.
func (s *Service) sameNameGroups(ctx context.Context, rowIDs []int64) [][]int64 {
	groups := make([][]int64, 0, len(rowIDs))
	index := map[string]int{}
	for _, id := range rowIDs {
		key := ""
		if row, err := s.store.NCTRow(ctx, id); err == nil {
			var fields Fields
			_ = json.Unmarshal(row.Fields, &fields)
			key = strings.ToLower(strings.TrimSpace(fields.NameRu))
		}
		if at, ok := index[key]; ok {
			groups[at] = append(groups[at], id)
			continue
		}
		if key != "" {
			index[key] = len(groups)
		}
		groups = append(groups, []int64{id})
	}
	return groups
}

// sendRow — черновик (если заявки ещё нет) → обновление (если есть) → модерация. Идемпотентно: заявка
// создаётся, только если ClaimNCTRow перевёл строку из draft в creating; повторный запуск её не создаст.
func (s *Service) sendRow(ctx context.Context, id int64) error {
	client, requestID, err := s.prepareRow(ctx, id)
	if err != nil || client == nil {
		return err
	}
	return s.moderateRow(ctx, id, client, requestID)
}

// prepareRow — первая половина отправки: заявка создана или обновлена, осталось отправить её на модерацию.
// Клиент nil — отправлять нечего: причина записана в строке или заявка уже на модерации / завершена.
func (s *Service) prepareRow(ctx context.Context, id int64) (*Client, int64, error) {
	row, err := s.store.NCTRow(ctx, id)
	if err != nil {
		return nil, 0, err
	}
	var fields Fields
	_ = json.Unmarshal(row.Fields, &fields)
	if !row.OKTRUConfirmed || fields.OKTRU == "" {
		return nil, 0, s.store.SetNCTRowError(ctx, id, "Подтвердите ОКТРУ перед отправкой")
	}
	// GTIN — до обращения к НКТ. Обувь (отметка «Это обувь» при загрузке инвойса) без GTIN не уходит: решение владельца,
	// 2026-12-28. Формат при загрузке не проверяется (в ячейке бывает «нет» или «4.6E+12») — отказ здесь.
	batch, err := s.store.NCTBatch(ctx, row.BatchID)
	if err != nil {
		return nil, 0, err
	}
	switch {
	case batch.Shoes && fields.GTIN == "":
		return nil, 0, s.store.SetNCTRowError(ctx, id, "Это обувь, а GTIN у строки нет — впишите GTIN в строке и отправьте снова")
	case fields.GTIN != "" && !gtinPattern.MatchString(fields.GTIN):
		fix := "исправьте его в строке или очистите"
		if batch.Shoes { // обуви без GTIN нельзя: очистка не поможет
			fix = "исправьте его в строке"
		}
		return nil, 0, s.store.SetNCTRowError(ctx, id, fmt.Sprintf("GTIN «%s» не подходит: %s — %s", fields.GTIN, gtinMessage, fix))
	}
	body, err := s.requestBody(ctx, fields)
	if err != nil {
		return nil, 0, s.store.SetNCTRowError(ctx, id, err.Error())
	}
	client, err := s.clientFor(ctx, row.BatchID)
	var noKey *service.ValidationError
	if errors.As(err, &noKey) {
		return nil, 0, s.store.SetNCTRowError(ctx, id, noKey.Message)
	} else if err != nil {
		return nil, 0, err
	}
	var requestID int64
	switch {
	case row.RequestID == nil && row.Status == "draft":
		claimed, err := s.store.ClaimNCTRow(ctx, id)
		if err != nil || !claimed {
			return nil, 0, err
		}
		requestID, err = client.CreateRequest(ctx, body)
		if err != nil {
			var apiErr *APIError
			if errors.As(err, &apiErr) && apiErr.Definite() {
				_, releaseErr := s.store.ReleaseNCTRow(ctx, id, err.Error())
				return nil, 0, releaseErr
			}
			// Ответа нет (обрыв, 5xx): заявка могла создаться. Повторно не создаём — сотрудник проверяет портал.
			return nil, 0, s.store.SetNCTRowError(ctx, id, "Не удалось понять, создана ли заявка ("+err.Error()+"). Проверьте список заявок на портале НКТ; если заявки нет — нажмите «Сбросить» и отправьте снова")
		}
		if err := s.store.SaveNCTRequestID(ctx, id, requestID); err != nil {
			return nil, 0, fmt.Errorf("заявка %d создана, но не сохранена: %w", requestID, err)
		}
	case row.RequestID != nil && (row.Status == "new" || row.Status == "underRevision" || row.Status == "cancelled"):
		requestID = *row.RequestID
		if err := client.UpdateRequest(ctx, requestID, body); err != nil {
			return nil, 0, s.sendFailed(ctx, id, client, requestID, err)
		}
	default:
		return nil, 0, nil // заявка создаётся или уже на модерации / завершена
	}
	return client, requestID, nil
}

// moderateRow — вторая половина отправки: заявка уходит на модерацию, строка — «На модерации».
func (s *Service) moderateRow(ctx context.Context, id int64, client *Client, requestID int64) error {
	if err := client.SendToModeration(ctx, requestID); err != nil {
		return s.sendFailed(ctx, id, client, requestID, err)
	}
	row, err := s.store.NCTRow(ctx, id)
	if err != nil {
		return err
	}
	row.Status, row.Error, row.StatusDetail, row.Duplicates = "onModeration", "", repository.JSON("{}"), repository.JSON("[]")
	return s.store.SaveNCTRowState(ctx, row, "Отправлена на модерацию")
}

// sendFailed — НКТ не принял обновление или модерацию. Отказ из‑за статуса заявки — не ошибка сотрудника: строку
// отправили повторно, а НКТ заявку уже двигал (партия 357-78, 2026-11-18). Ждёт выбора похожих карточек — продолжаем
// с новой (решение 2026-11-17); статус другой («Transition not allowed», «Cannot edit request in current status»,
// «request.on.moderation») — записываем настоящий статус из НКТ. Остальное — ошибка в строке.
func (s *Service) sendFailed(ctx context.Context, id int64, client *Client, requestID int64, err error) error {
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		return s.store.SetNCTRowError(ctx, id, err.Error())
	}
	switch message := apiErr.Message; {
	case strings.Contains(message, "duplicate.review.required"):
		if err := client.DuplicateDecision(ctx, requestID, "CONTINUE", ""); err != nil && !notInDuplicateReview(err) {
			return s.store.SetNCTRowError(ctx, id, err.Error())
		}
		row, err := s.store.NCTRow(ctx, id)
		if err != nil {
			return err
		}
		row.Status, row.Error, row.Duplicates = "onModeration", "", repository.JSON("[]")
		return s.store.SaveNCTRowState(ctx, row, "Похожие карточки в НКТ — продолжено с новой карточкой")
	case strings.Contains(message, "Transition not allowed"), strings.Contains(message, "Cannot edit request in current status"),
		strings.Contains(message, "request.on.moderation"):
		row, err := s.store.NCTRow(ctx, id)
		if err != nil {
			return err
		}
		return s.pollRow(ctx, row)
	}
	return s.store.SetNCTRowError(ctx, id, err.Error())
}

// requestBody — тело заявки с кодами справочников вместо названий страны и единицы.
func (s *Service) requestBody(ctx context.Context, f Fields) (ProductRequest, error) {
	// Страна обязательна для НКТ (без неё — 422 «Country of origin is required»). Она берётся из ячейки производителя
	// инвойса («…», Китай), нет её там — Китай (DefaultCountry); пустой она бывает, только если сотрудник очистил поле.
	if strings.TrimSpace(f.Country) == "" {
		return ProductRequest{}, errors.New("Не указана страна происхождения — впишите страну в колонку «Страна»")
	}
	country, err := s.store.NCTDictionaryLookup(ctx, "country", f.Country)
	if err != nil && f.Country != "" {
		return ProductRequest{}, fmt.Errorf("Страны «%s» нет в справочнике НКТ — исправьте страну", f.Country)
	}
	unit, err := s.store.NCTDictionaryLookup(ctx, "measure_unit", f.MeasureUnit)
	if err != nil && f.MeasureUnit != "" {
		return ProductRequest{}, fmt.Errorf("Единицы «%s» нет в справочнике НКТ — загрузите справочники или исправьте единицу", f.MeasureUnit)
	}
	return RequestBody(f, country.Code, unit.Code), nil
}

// pollStatuses — заявки, статус которых меняет НКТ, а не сотрудник.
var pollStatuses = []string{"onModeration", "accepted", "readyToPublish"}

// Refresh — опросить статусы сейчас (страница партии при открытии).
func (s *Service) Refresh() { kick(s.pollKick) }

func (s *Service) pollWorker(ctx context.Context) {
	ticker := time.NewTicker(s.pollEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-s.pollKick:
		}
		if len(s.clients) == 0 {
			continue
		}
		rows, err := s.db.NCTRowsWithStatus(ctx, pollStatuses)
		if err != nil {
			log.Printf("nct: poll: %v", err)
			continue
		}
		// Заявки, которые ждут решения по похожим карточкам (в том числе с прошлых версий): опрос сам продолжит с новой.
		revision, err := s.db.NCTRowsWithStatus(ctx, []string{"underRevision"})
		if err != nil {
			log.Printf("nct: poll: %v", err)
		}
		for _, row := range revision {
			if hasDuplicates(row.Duplicates) {
				rows = append(rows, row)
			}
		}
		for _, row := range rows {
			if err := s.pollRow(ctx, row); err != nil {
				log.Printf("nct: poll row %d: %v", row.ID, err)
			}
		}
	}
}

// hasDuplicates — в строке сохранён непустой список похожих карточек.
func hasDuplicates(raw repository.JSON) bool {
	var items []json.RawMessage
	return json.Unmarshal(raw, &items) == nil && len(items) > 0
}

// pollRow — статус заявки: NTIN и ссылка (completed, existingProductSelected, rejected с существующей
// карточкой), замечания, похожие карточки (с автовыбором по порогу, если он включён).
func (s *Service) pollRow(ctx context.Context, row repository.NCTRow) error {
	client, err := s.clientFor(ctx, row.BatchID)
	if err != nil {
		return err
	}
	status, raw, err := client.Status(ctx, *row.RequestID)
	if err != nil {
		return err
	}
	if status.Code != "" {
		row.Status = status.Code
	}
	if status.NTIN != "" {
		row.NTIN, row.ProductURL = status.NTIN, status.ProductURL
	}
	row.StatusDetail, row.Error = repository.JSON(raw), ""
	comment := firstNonEmpty(status.Comment, status.Reason, status.Value)
	if !hasCyrillic(comment) { // английский комментарий НКТ («Potential duplicate products found») — по-русски
		comment, _ = translatePhrase(comment)
	}
	if status.Code != "underRevision" {
		row.Duplicates = repository.JSON("[]") // решение по похожим карточкам принято
	}
	if status.Code == "underRevision" && status.NextAction != nil && strings.Contains(status.NextAction.Endpoint, "/duplicates") {
		duplicates, err := client.Duplicates(ctx, *row.RequestID)
		if err != nil {
			return err
		}
		row.Duplicates, _ = json.Marshal(duplicates)
		if best, ok := s.autoDuplicate(ctx, duplicates); ok {
			if err := client.DuplicateDecision(ctx, *row.RequestID, "USE_EXISTING", best.NTIN); err != nil {
				row.Error = err.Error()
			} else {
				row.Status = "onModeration"
				comment = fmt.Sprintf("Автоматически выбрана существующая карточка %s (совпадение %.1f %%)", best.NTIN, best.Similarity)
			}
		} else if err := client.DuplicateDecision(ctx, *row.RequestID, "CONTINUE", ""); err != nil && !notInDuplicateReview(err) {
			// Решение не прошло — похожие карточки остаются в строке: сотрудник выберет сам, опрос попробует ещё раз.
			row.Error = err.Error()
		} else {
			// Каждой строке инвойса — своя карточка (решение 2026-11-17): похожие карточки НКТ не выбираем и не спрашиваем.
			row.Status, row.Duplicates = "onModeration", repository.JSON("[]")
			comment = "Похожие карточки в НКТ — продолжено с новой карточкой"
		}
	}
	return s.store.SaveNCTRowState(ctx, row, comment)
}

// notInDuplicateReview — решение по похожим карточкам НКТ уже принял: статус ещё отдаёт «выберите похожую», а
// duplicate-decision отвечает 422 «is not in DUPLICATE_REVIEW» (заявка 50693719, 2026-11-18). Считаем, что продолжено
// с новой карточкой, и ждём следующего статуса — без ошибки и выбора у сотрудника.
func notInDuplicateReview(err error) bool {
	var apiErr *APIError
	return errors.As(err, &apiErr) && strings.Contains(apiErr.Message, "not in DUPLICATE_REVIEW")
}

func (s *Service) autoDuplicate(ctx context.Context, duplicates []Duplicate) (Duplicate, bool) {
	settings, err := loadSettings(ctx, s.store)
	if err != nil || settings.AutoDuplicateThreshold <= 0 {
		return Duplicate{}, false
	}
	var best Duplicate
	for _, d := range duplicates {
		if d.NTIN != "" && d.Similarity > best.Similarity {
			best = d
		}
	}
	return best, best.NTIN != "" && best.Similarity >= settings.AutoDuplicateThreshold
}

// DuplicateDecision — выбор сотрудника по похожим карточкам: CONTINUE или USE_EXISTING с ntin.
func (s *Service) DuplicateDecision(ctx context.Context, id int64, decision, ntin string) error {
	row, err := s.store.NCTRow(ctx, id)
	if err != nil {
		return err
	}
	if decision != "CONTINUE" && decision != "USE_EXISTING" || decision == "USE_EXISTING" && strings.TrimSpace(ntin) == "" {
		return &service.ValidationError{Field: "decision", Message: "Выберите карточку или «Продолжить с новой»"}
	}
	if row.RequestID == nil || row.Status != "underRevision" {
		return &service.ValidationError{Message: "Заявка не ждёт решения по похожим карточкам"}
	}
	if decision == "CONTINUE" {
		ntin = ""
	}
	client, err := s.clientFor(ctx, row.BatchID)
	if err != nil {
		return err
	}
	if err := client.DuplicateDecision(ctx, *row.RequestID, decision, strings.TrimSpace(ntin)); err != nil {
		// Строка могла устареть: НКТ уже решил сам («is not in DUPLICATE_REVIEW (current=PASSED)», заявка 50537379,
		// 2026-11-17). Заявка больше не на доработке — вместо ошибки записываем её настоящий статус и NTIN.
		if status, _, statusErr := client.Status(ctx, *row.RequestID); statusErr == nil && status.Code != "" && (status.Code != "underRevision" || notInDuplicateReview(err)) {
			return s.pollRow(ctx, row)
		}
		return err
	}
	comment := "Продолжить с новой карточкой"
	if ntin != "" {
		comment = "Выбрана существующая карточка " + ntin
	}
	row.Status, row.Error, row.Duplicates = "onModeration", "", repository.JSON("[]")
	if err := s.store.SaveNCTRowState(ctx, row, comment); err != nil {
		return err
	}
	kick(s.pollKick)
	return nil
}

// Publish — опубликовать заявку в статусе readyToPublish (если автопубликация не сработала).
func (s *Service) Publish(ctx context.Context, id int64) error {
	row, err := s.store.NCTRow(ctx, id)
	if err != nil {
		return err
	}
	if row.RequestID == nil || row.Status != "readyToPublish" {
		return &service.ValidationError{Message: "Опубликовать можно заявку в статусе «Готов к публикации»"}
	}
	client, err := s.clientFor(ctx, row.BatchID)
	if err != nil {
		return err
	}
	if err := client.Publish(ctx, *row.RequestID); err != nil {
		return err
	}
	kick(s.pollKick)
	return nil
}

// deletableStatuses — статусы, в которых заявку можно удалить в НКТ: она ещё не на модерации и не завершена.
var deletableStatuses = []string{"new", "underRevision", "cancelled"}

// DeleteRequest — «Удалить заявку»: заявка удаляется в НКТ, строка снова «Не отправлена» с теми же полями — поправить
// и отправить новой заявкой.
func (s *Service) DeleteRequest(ctx context.Context, id int64) error {
	row, err := s.store.NCTRow(ctx, id)
	if err != nil {
		return err
	}
	if row.RequestID == nil || !slices.Contains(deletableStatuses, row.Status) {
		return &service.ValidationError{Message: "Удалить можно заявку в статусе «Новая», «На доработке» или «Отозвано»"}
	}
	client, err := s.clientFor(ctx, row.BatchID)
	if err != nil {
		return err
	}
	if err := client.DeleteRequest(ctx, *row.RequestID); err != nil {
		return err
	}
	_, err = s.store.DetachNCTRequest(ctx, id, *row.RequestID)
	return err
}

// Cancel — «Отозвать»: заявка снимается с модерации и становится «Отозвано» — её можно править и отправить снова.
func (s *Service) Cancel(ctx context.Context, id int64) error {
	row, err := s.store.NCTRow(ctx, id)
	if err != nil {
		return err
	}
	if row.RequestID == nil || row.Status != "onModeration" {
		return &service.ValidationError{Message: "Отозвать можно заявку в статусе «На модерации»"}
	}
	client, err := s.clientFor(ctx, row.BatchID)
	if err != nil {
		return err
	}
	if err := client.CancelRequest(ctx, *row.RequestID); err != nil {
		return err
	}
	row.Status, row.Error = "cancelled", ""
	if err := s.store.SaveNCTRowState(ctx, row, "Отозвана с модерации"); err != nil {
		return err
	}
	kick(s.pollKick)
	return nil
}

// Recreate — «Создать заново»: заявку отклонили и NTIN нет, а править отклонённую НКТ не даёт. Строка снова
// черновик без заявки — сотрудник правит поля и отправляет новой заявкой; прежняя остаётся на портале отклонённой.
func (s *Service) Recreate(ctx context.Context, id int64) error {
	recreated, err := s.store.RecreateNCTRow(ctx, id)
	if err == nil && !recreated {
		return &service.ValidationError{Message: "Создать заново можно только отклонённую заявку без NTIN"}
	}
	return err
}

// Reset — строка зависла в creating (ответ НКТ не получен): сотрудник проверил портал, заявки там нет.
func (s *Service) Reset(ctx context.Context, id int64) error {
	released, err := s.store.ReleaseNCTRow(ctx, id, "")
	if err == nil && !released {
		return &service.ValidationError{Message: "Сбросить можно только строку, у которой заявка создавалась без ответа НКТ"}
	}
	return err
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// companies — компании с ключом НКТ по алфавиту: выбор при загрузке инвойса.
func (s *Service) companies() []string {
	names := make([]string, 0, len(s.clients))
	for name := range s.clients {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// anyClient — клиент для общих справочников НКТ (страны, единицы одинаковы у всех компаний); без ключей — nil,
// его вызовы вернут ErrNotConfigured.
func (s *Service) anyClient() *Client {
	if names := s.companies(); len(names) > 0 {
		return s.clients[names[0]]
	}
	return nil
}

// clientFor — клиент с ключом компании партии: заявки партии подаются и опрашиваются от её имени.
func (s *Service) clientFor(ctx context.Context, batchID int64) (*Client, error) {
	batch, err := s.store.NCTBatch(ctx, batchID)
	if err != nil {
		return nil, err
	}
	if client := s.clients[batch.Company]; client != nil {
		return client, nil
	}
	if batch.Company == "" {
		return nil, &service.ValidationError{Message: "У партии не указана компания — ключ НКТ не выбрать"}
	}
	return nil, &service.ValidationError{Message: fmt.Sprintf("Нет ключа НКТ компании «%s»: задайте NCT_API_KEY_%s на сервере", batch.Company, batch.Company)}
}

// checkBatchInput — название инвойса (обязательно, до 100 знаков; заголовок партии в списке) и компания (только с ключом НКТ: иначе заявки партии
// не отправить); возвращает их без лишних пробелов.
func (s *Service) checkBatchInput(invoiceNumber, company string) (string, string, error) {
	invoiceNumber = strings.Join(strings.Fields(strings.ToValidUTF8(invoiceNumber, "")), " ")
	company = strings.TrimSpace(company)
	switch {
	case invoiceNumber == "":
		return "", "", &service.ValidationError{Field: "invoiceNumber", Message: "Укажите название инвойса"}
	case len([]rune(invoiceNumber)) > 100:
		return "", "", &service.ValidationError{Field: "invoiceNumber", Message: "Название инвойса — не длиннее 100 знаков"}
	case len(s.clients) == 0:
		return "", "", &service.ValidationError{Field: "company", Message: "Нет компаний с ключом НКТ: задайте на сервере NCT_API_KEY_<компания>"}
	case s.clients[company] == nil:
		return "", "", &service.ValidationError{Field: "company", Message: "Выберите компанию, от которой подаются заявки в НКТ"}
	}
	return invoiceNumber, company, nil
}
