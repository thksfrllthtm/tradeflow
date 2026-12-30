package httpapi

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/config"
	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/auth"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/photostore"
	"github.com/gin-gonic/gin"
	"github.com/xuri/excelize/v2"
)

// sessionUser — сессия из cookie принадлежит этому сотруднику (остальные методы AuthRepository тесту не нужны).
type sessionUser struct {
	auth.AuthRepository
	user repository.User
}

func (s sessionUser) UserBySessionToken(context.Context, string) (repository.User, error) {
	return s.user, nil
}

// markingRepository — память БД маркировок (настройки, файлы) и хранилище исходников в памяти.
type markingRepository struct {
	settings map[string]string
	files    map[int64]*repository.MarkingFile
	nextID   int64
	store    *photostore.Store
	// beforeSent — вызывается в MarkMarkingSent перед сравнением updated_at (гонка в тестах); nil — нет.
	beforeSent func()
	// beforeReturned — вызывается в MarkMarkingReturned перед проверкой sent_count (гонка в тестах); nil — нет.
	beforeReturned func()
	// beforeStages — вызывается в SaveMarkingStages перед сравнением updated_at (гонка в тестах); nil — нет.
	beforeStages func()
	// beforeSheet — вызывается в ReplaceMarkingSheet перед проверкой received_count (гонка в тестах); nil — нет.
	beforeSheet func()
	// beforeDelete — вызывается в DeleteMarkingFile перед проверкой автора (гонка в тестах); nil — нет.
	beforeDelete func()
	// boxNo — последний выданный номер коробки (marking_box_no_seq); 0 — ещё ни одного, первый — 15271.
	boxNo int64
	// codes — коды маркировки (marking_codes) по порядку id.
	codes []repository.MarkingCode
	// users — сотрудники (роль владельца, имя импортера заказа, UserByID); кого нет — роль "" (не импортер).
	users map[int64]repository.User
	// shipments — передачи кодов карго по порядку id; shipped — код (marking_codes.code) → id его передачи (shipment_id;
	// нет — код на складе).
	shipments []repository.MarkingShipment
	shipped   map[string]int64
	// cargoAccepted — код в принятой карго строке передачи (marking_codes.cargo_accepted).
	cargoAccepted map[string]bool
	// beforeShipment — вызывается в CreateMarkingShipment перед проверкой ключа запроса (одновременный запрос в тестах);
	// nil — нет.
	beforeShipment func()
	// importerShipments — передачи карго импортёрам по порядку id; importerShipped — код → id его передачи импортёру
	// (importer_shipment_id; нет — код у карго или ещё не у него). Методы — marking_importer_shipments_test.go.
	importerShipments []repository.MarkingImporterShipment
	importerShipped   map[string]int64
	// importerOperations — операции импортёров по порядку id; circulated, handed — код → id операции ввода в оборот
	// (circulation_id) и передачи клиенту (handover_id). Методы — marking_importer_operations_test.go.
	importerOperations []repository.MarkingImporterOperation
	circulated, handed map[string]int64
	// clientShipments — накладные импортёров клиентам по порядку id; clientShipped — код → id его накладной
	// (client_shipment_id). Методы — marking_client_shipments_test.go.
	clientShipments []repository.MarkingClientShipment
	clientShipped   map[string]int64
	// writeoffs — записанные списания кодов (SaveMarkingStages) по порядку; deletedBy — кто удалил заказ (actor) по его id.
	writeoffs []repository.MarkingWriteoff
	deletedBy map[int64]int64
}

// shippedIn — есть ли среди кодов файла fileID, для которых match — true, переданные карго (как триггер
// marking_codes_keep_shipped перед удалением).
func (r *markingRepository) shippedIn(fileID int64, match func(repository.MarkingCode) bool) bool {
	return slices.ContainsFunc(r.codes, func(c repository.MarkingCode) bool { return c.FileID == fileID && r.shipped[c.Code] != 0 && match(c) })
}

// openReady — как openReadyMarks репозитория (условие markingMarksReady) после записи заказа file: маркировки открываются
// клиенту, updated_at не меняется.
func (r *markingRepository) openReady(file *repository.MarkingFile) {
	if file.MarksOpenedAt != nil || file.ReceivedCount == 0 || file.ReceivedCount+file.RejectedCount != file.RowCount {
		return
	}
	ready := r.role(file.ClientID) == repository.RoleClient && (file.SentCount > 0 || file.ReturnedAt == nil)
	if repository.OrderAuthorRole(r.role(file.CreatedBy)) {
		ready = file.SentCount > 0
	}
	if ready {
		file.MarksOpenedAt = new(time.Now())
	}
}

// role — роль сотрудника id (nil или неизвестный — "").
func (r *markingRepository) role(id *int64) string {
	if id == nil {
		return ""
	}
	return r.users[*id].Role
}

// userName — имя (или email) сотрудника id, как в запросах репозитория (пустое имя — email); nil — "", кого нет
// в users — «Alina».
func (r *markingRepository) userName(id *int64) string {
	if id == nil {
		return ""
	}
	user, ok := r.users[*id]
	switch {
	case !ok:
		return "Alina"
	case user.Name != "":
		return user.Name
	}
	return user.Email
}

// holder — владелец кодов заказа, как markingHolder репозитория: создатель — клиент или поставщик; у заказа сотрудника — его
// клиент, если маркировки открыты или коды заказа в его передачах; иначе nil.
func (r *markingRepository) holder(file *repository.MarkingFile) *int64 {
	switch {
	case file.CreatedBy == nil:
		return nil
	case repository.OrderAuthorRole(r.role(file.CreatedBy)):
		return file.CreatedBy
	case r.role(file.ClientID) == repository.RoleClient && (file.MarksOpenedAt != nil || r.shippedIn(file.ID, func(c repository.MarkingCode) bool {
		return r.shipments[r.shipped[c.Code]-1].ClientID == *file.ClientID
	})):
		return file.ClientID
	}
	return nil
}

// noLogin — клиент заказа сам войти не может, как markingNoLogin репозитория.
func (r *markingRepository) noLogin(file *repository.MarkingFile) bool {
	return file.ClientID != nil && r.userNoLogin(*file.ClientID)
}

// userNoLogin — сотрудник id — клиент и сам войти не может.
func (r *markingRepository) userNoLogin(id int64) bool {
	user := r.users[id]
	return user.Role == repository.RoleClient && (user.DisabledAt != nil || strings.HasSuffix(user.Email, "@clients.invalid"))
}

// orderClient — клиент, которого markingServer заводит в users, а multipartRequest указывает клиентом заказа.
const orderClient int64 = 900

// orderImporter — импортёр, которого markingServer заводит в users, а multipartRequest указывает импортёром заказа (его
// смотрят только у поставщика).
const orderImporter int64 = 901

// MarkingClients — как SQL репозитория: действующие клиенты по имени, затем id.
func (r *markingRepository) MarkingClients(context.Context) ([]repository.MarkingClient, error) {
	clients := []repository.MarkingClient{}
	for _, id := range slices.Sorted(maps.Keys(r.users)) {
		if user := r.users[id]; user.Role == repository.RoleClient && user.DisabledAt == nil {
			clients = append(clients, repository.MarkingClient{ID: id, Name: r.userName(&id), NoLogin: r.userNoLogin(id)})
		}
	}
	slices.SortStableFunc(clients, func(a, b repository.MarkingClient) int { return strings.Compare(a.Name, b.Name) })
	return clients, nil
}

func (r *markingRepository) UserByID(_ context.Context, id int64) (repository.User, error) {
	if user, ok := r.users[id]; ok {
		return user, nil
	}
	return repository.User{}, repository.ErrNotFound
}

// TakeMarkingFile — как условный UPDATE репозитория: только отправленный, никем не взятый заказ известного владельца
// не импортера.
func (r *markingRepository) TakeMarkingFile(_ context.Context, id, userID int64) error {
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if file.SentCount == 0 || file.AssigneeID != nil || file.CreatedBy == nil || r.role(file.CreatedBy) == repository.RoleImporter {
		return repository.ErrMarkingNotFree
	}
	file.AssigneeID = &userID
	return nil
}

// WithdrawMarkingFile — как условный UPDATE репозитория: только свой отправленный, никем не взятый заказ; нет или
// чужой — ErrNotFound.
func (r *markingRepository) WithdrawMarkingFile(_ context.Context, id, userID int64) error {
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if file.CreatedBy == nil || *file.CreatedBy != userID {
		return repository.ErrNotFound
	}
	if file.SentCount == 0 || file.AssigneeID != nil || file.ReceivedCount > 0 {
		return repository.ErrMarkingNotFree
	}
	file.SentCount, file.MarksOpenedAt = 0, nil
	closeRequests(file)
	file.UpdatedAt = time.Now()
	return nil
}

// closeRequests — как repository.closeMarkingRequests: просьба о строках и ответ на неё сняты, просьбы изменить строку без
// кодов сняты, о строке с кодами остаются (настоящий запрос — TestMarkingRequestsClosed).
func closeRequests(file *repository.MarkingFile) {
	file.RowsAsked, file.RowsNote = 0, ""
	var rows []marking.Row
	if file.EditAskedCount == 0 || json.Unmarshal(file.TableRows, &rows) != nil {
		return
	}
	file.EditAskedCount = 0
	for i := range rows {
		switch {
		case rows[i].Edit != marking.EditAsked:
		case rows[i].Marks > 0:
			file.EditAskedCount++
		default:
			rows[i].Edit, rows[i].EditNote, rows[i].EditAt = "", "", nil
		}
	}
	file.TableRows, _ = json.Marshal(rows)
}

// ReleaseMarkingFile — как UPDATE репозитория: импортеру — только закреплённый за ним и уже отправленный или
// возвращённый, AllUsers — любой.
func (r *markingRepository) ReleaseMarkingFile(_ context.Context, id, userID int64) error {
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if userID != repository.AllUsers && (file.AssigneeID == nil || *file.AssigneeID != userID) {
		return repository.ErrMarkingNotAssignee
	}
	if userID != repository.AllUsers && file.SentCount == 0 && file.ReturnedAt == nil {
		return repository.ErrNotFound
	}
	file.AssigneeID = nil
	return nil
}

// SetMarkingClient — как условный UPDATE репозитория (коды в передачах — repository.TestSetMarkingClient).
func (r *markingRepository) SetMarkingClient(_ context.Context, id, clientID int64) error {
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if file.ClientID != nil && (file.CreatedBy != nil && *file.CreatedBy == *file.ClientID || file.MarksOpenedAt != nil) {
		return repository.ErrMarkingClientFixed
	}
	file.ClientID = &clientID
	r.openReady(file)
	return nil
}

// AssignMarkingFile — как условный UPDATE репозитория: владелец заказа не импортер.
func (r *markingRepository) AssignMarkingFile(_ context.Context, id, userID int64) error {
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if r.role(file.CreatedBy) == repository.RoleImporter {
		return repository.ErrMarkingOwnerImporter
	}
	file.AssigneeID = &userID
	return nil
}

// TransferMarkingFile — как транзакция репозитория: только заказ другого импортёра без закрепления и только
// действующему импортёру; новый автор — userID.
func (r *markingRepository) TransferMarkingFile(_ context.Context, id, userID int64) error {
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if file.CreatedBy == nil || r.role(file.CreatedBy) != repository.RoleImporter || *file.CreatedBy == userID {
		return repository.ErrMarkingOwnerImporter
	}
	if file.AssigneeID != nil {
		return repository.ErrMarkingAssigned
	}
	if heir, ok := r.users[userID]; !ok || heir.Role != repository.RoleImporter || heir.DisabledAt != nil {
		return repository.ErrMarkingImporterGone
	}
	file.CreatedBy = &userID
	return nil
}

func (r *markingRepository) Setting(_ context.Context, key string) (string, error) {
	return r.settings[key], nil
}

func (r *markingRepository) SaveSetting(_ context.Context, key, value string, _ int64) error {
	r.settings[key] = value
	return nil
}

func (r *markingRepository) CreateMarkingFile(_ context.Context, file *repository.MarkingFile) error {
	r.nextID++
	file.ID, file.CreatedAt, file.UpdatedAt = r.nextID, time.Now(), time.Now()
	stored := *file
	r.files[file.ID] = &stored
	return nil
}

func (r *markingRepository) file(id int64) (*repository.MarkingFile, error) {
	if file, ok := r.files[id]; ok {
		return file, nil
	}
	return nil, repository.ErrNotFound
}

func (r *markingRepository) SetMarkingFileSource(_ context.Context, id int64, key string) error {
	file, err := r.file(id)
	if err == nil {
		file.SourceKey = key
	}
	return err
}

func (r *markingRepository) MarkingFileParsing(_ context.Context, id int64) (bool, error) {
	file, ok := r.files[id]
	return ok && file.Parsing, nil
}

// FinishMarkingParse — как условный UPDATE репозитория: только пока у файла стоит parsing.
func (r *markingRepository) FinishMarkingParse(_ context.Context, in *repository.MarkingFile) error {
	if file, ok := r.files[in.ID]; ok && file.Parsing {
		file.TableRows, file.RowCount, file.ReadyCount, file.AskCount = in.TableRows, in.RowCount, in.ReadyCount, in.AskCount
		file.CheckAI, file.Parsing, file.UpdatedAt = in.CheckAI, false, time.Now()
	}
	return nil
}

func (r *markingRepository) StopMarkingParsing(_ context.Context, id int64) error {
	for _, file := range r.files {
		if file.Parsing && (id == repository.AllMarkingFiles || file.ID == id) {
			file.Parsing, file.UpdatedAt = false, time.Now()
		}
	}
	return nil
}

func (r *markingRepository) StopStaleMarkingParsing(_ context.Context, before time.Time) error {
	for _, file := range r.files {
		if file.Parsing && file.CreatedAt.Before(before) {
			file.Parsing, file.UpdatedAt = false, time.Now()
		}
	}
	return nil
}

// MarkingFiles — как SQL репозитория: только файлы userID (importer — и закреплённые за ним возвращённые, отправленные на модерацию,
// заказы импортеров и те, коды которых он принял, клиенту — и заказы сотрудников, коды которых ведёт он), новые сверху, имена — userName.
func (r *markingRepository) MarkingFiles(_ context.Context, userID int64, importer bool) ([]repository.MarkingFileSummary, error) {
	items := []repository.MarkingFileSummary{}
	for _, id := range slices.Backward(slices.Sorted(maps.Keys(r.files))) {
		f := r.files[id]
		own := sameID(f.CreatedBy, &userID) || sameID(r.holder(f), &userID)
		assigned := f.AssigneeID != nil && *f.AssigneeID == userID && f.ReturnedAt != nil
		if userID != repository.AllUsers && !own && !(importer && (assigned || f.SentCount > 0 || r.role(f.CreatedBy) == repository.RoleImporter || r.holdsCodes(userID, id))) {
			continue
		}
		var ai struct{ Skipped int }
		json.Unmarshal(f.CheckAI, &ai) // как COALESCE((check_ai->>'skipped')::int, 0)
		items = append(items, repository.MarkingFileSummary{ID: f.ID, Name: f.Name, Sheet: f.Sheet, Rows: f.RowCount, AISkipped: ai.Skipped > 0,
			Ready: f.ReadyCount, Ask: f.AskCount, Checked: f.CheckedAt != nil, Remarks: f.RemarkCount, CheckedRows: f.CheckedCount,
			Sent: f.SentCount, Processing: f.ProcessingCount, Received: f.ReceivedCount, Rejected: f.RejectedCount,
			ReturnedAt: f.ReturnedAt, HasSource: f.SourceKey != "", Parsing: f.Parsing, CreatedBy: f.CreatedBy, CreatedByName: r.userName(f.CreatedBy), CreatedAt: f.CreatedAt,
			CreatedByRole: r.role(f.CreatedBy), AssigneeID: f.AssigneeID, AssigneeName: r.userName(f.AssigneeID), MarksOpenedAt: f.MarksOpenedAt,
			ClientID: f.ClientID, ClientName: r.userName(f.ClientID), ClientNoLogin: r.noLogin(f), EditAsked: f.EditAskedCount, EditOpen: f.EditOpenCount, RowsAsked: f.RowsAsked})
	}
	return items, nil
}

// MarkingFilesByID — как SQL репозитория: строки списка файлов ids, новые сверху.
func (r *markingRepository) MarkingFilesByID(ctx context.Context, ids []int64) ([]repository.MarkingFileSummary, error) {
	all, _ := r.MarkingFiles(ctx, repository.AllUsers, false)
	return slices.DeleteFunc(all, func(item repository.MarkingFileSummary) bool { return !slices.Contains(ids, item.ID) }), nil
}

// MarkingCargoShipments — как SQL репозитория: передачи логиста cargoID, кроме отклонённых целиком, по id; fileID > 0 —
// только со строками заказа fileID.
func (r *markingRepository) MarkingCargoShipments(_ context.Context, cargoID, fileID int64) ([]repository.MarkingShipment, error) {
	shipments := []repository.MarkingShipment{}
	for i := range r.shipments {
		shipment, _ := r.shipment(int64(i + 1))
		if shipment.CargoID != cargoID || shipment.Status == repository.MarkingShipmentRejected {
			continue
		}
		var items []repository.MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return nil, err
		}
		if fileID == 0 || slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool { return item.FileID == fileID }) {
			shipments = append(shipments, shipment)
		}
	}
	return shipments, nil
}

func (r *markingRepository) MarkingFileAccess(_ context.Context, id int64) (repository.MarkingAccess, error) {
	file, err := r.file(id)
	if err != nil {
		return repository.MarkingAccess{}, err
	}
	if file.CreatedBy == nil {
		return repository.MarkingAccess{}, repository.ErrNotFound
	}
	return repository.MarkingAccess{Owner: *file.CreatedBy, OwnerRole: r.role(file.CreatedBy), Sent: file.SentCount > 0, Returned: file.ReturnedAt != nil,
		Assignee: file.AssigneeID, Holder: r.holder(file), ClientNoLogin: r.noLogin(file), EditOpen: file.EditOpenCount > 0,
		MarksOpened: file.MarksOpenedAt != nil, RowsAsked: file.RowsAsked, EditAsked: file.EditAskedCount}, nil
}

// MarkMarkingSent — как условный UPDATE репозитория: только если updated_at файла — updatedAt (прочитанное при
// отправке). beforeSent (если задан) выполняется перед сравнением — «пока шла отправка».
func (r *markingRepository) MarkMarkingSent(_ context.Context, id int64, updatedAt time.Time, rows repository.JSON) error {
	if r.beforeSent != nil {
		r.beforeSent()
	}
	file, ok := r.files[id]
	if !ok || !file.UpdatedAt.Equal(updatedAt) {
		return repository.ErrMarkingChanged
	}
	file.SentCount, file.SentAt, file.ReturnedAt = file.RowCount, new(time.Now()), nil
	file.RowsAsked, file.RowsNote = 0, ""
	if rows != nil {
		var table []marking.Row
		if err := json.Unmarshal(rows, &table); err != nil {
			return err
		}
		file.TableRows, file.RejectedCount, file.EditOpenCount, file.MarksOpenedAt = rows, 0, 0, nil
		for _, row := range table {
			if row.Stage == marking.StageRejected {
				file.RejectedCount++
			}
		}
	}
	r.openReady(file)
	return nil
}

// SaveMarkingStages — как транзакция репозитория: только если updated_at файла — updatedAt; код уже есть — ошибка,
// ничего не записано. Списания written запоминаются как пришли. beforeStages (если задан) выполняется перед сравнением.
func (r *markingRepository) SaveMarkingStages(_ context.Context, in *repository.MarkingFile, updatedAt time.Time, removed []int, codes []repository.MarkingCode, written ...repository.MarkingWriteoff) error {
	if r.beforeStages != nil {
		r.beforeStages()
	}
	file, ok := r.files[in.ID]
	if !ok || !file.UpdatedAt.Equal(updatedAt) {
		return repository.ErrMarkingChanged
	}
	if r.shippedIn(in.ID, func(c repository.MarkingCode) bool { return slices.Contains(removed, c.SourceRow) }) {
		return repository.ErrMarkingCodesShipped
	}
	kept := slices.DeleteFunc(slices.Clone(r.codes), func(c repository.MarkingCode) bool { return c.FileID == in.ID && slices.Contains(removed, c.SourceRow) })
	unique := map[string]bool{}
	for _, code := range kept {
		unique[code.Code] = true
	}
	for _, code := range codes {
		if unique[code.Code] {
			return errors.New("duplicate marking code")
		}
		unique[code.Code] = true
		kept = append(kept, code)
	}
	r.codes = kept
	file.ReadyCount, file.AskCount = in.ReadyCount, in.AskCount
	setCheckedRows(file, in)
	file.TableRows, file.ProcessingCount, file.ReceivedCount, file.RejectedCount = in.TableRows, in.ProcessingCount, in.ReceivedCount, in.RejectedCount
	file.EditAskedCount, file.EditOpenCount = in.EditAskedCount, in.EditOpenCount
	if in.ReceivedCount == 0 {
		file.MarksOpenedAt = nil
	}
	if in.SentAt != nil {
		file.SentAt = in.SentAt
	} else if file.SentAt == nil && in.ProcessingCount+in.ReceivedCount+in.RejectedCount > 0 {
		file.SentAt = new(time.Now())
	}
	r.writeoffs = append(r.writeoffs, written...)
	r.openReady(file)
	file.UpdatedAt = time.Now()
	return nil
}

// SaveMarkingRowsRequest — как условный UPDATE репозитория: просьба о новых строках, withTable — и таблица со счётчиками;
// только если заказ не менялся с чтения.
// setCheckedRows — как в репозитории: отпечатки и число проверенных пишутся, только если в записи in они есть.
func setCheckedRows(file, in *repository.MarkingFile) {
	if len(in.CheckedRows) > 0 && string(in.CheckedRows) != "null" {
		file.CheckedRows, file.CheckedCount = in.CheckedRows, in.CheckedCount
	}
}

func (r *markingRepository) SaveMarkingRowsRequest(_ context.Context, in *repository.MarkingFile, withTable bool) error {
	file, ok := r.files[in.ID]
	if !ok || !file.UpdatedAt.Equal(in.UpdatedAt) {
		return repository.ErrMarkingChanged
	}
	file.RowsAsked, file.RowsNote = in.RowsAsked, in.RowsNote
	if withTable {
		file.TableRows, file.RowCount, file.ReadyCount, file.AskCount = in.TableRows, in.RowCount, in.ReadyCount, in.AskCount
		file.CheckedCount, file.EditAskedCount, file.EditOpenCount = in.CheckedCount, in.EditAskedCount, in.EditOpenCount
		setCheckedRows(file, in)
	}
	file.UpdatedAt = time.Now()
	return nil
}

// NextMarkingBoxNumbers — как последовательность: n следующих номеров, начиная с 15271.
func (r *markingRepository) NextMarkingBoxNumbers(_ context.Context, n int) ([]int64, error) {
	numbers := make([]int64, n)
	for i := range numbers {
		r.boxNo = max(r.boxNo+1, 15271)
		numbers[i] = r.boxNo
	}
	return numbers, nil
}

func (r *markingRepository) MarkingCodes(_ context.Context, fileID int64, sourceRow int) ([]string, error) {
	codes := []string{}
	for _, code := range r.codes {
		if code.FileID == fileID && code.SourceRow == sourceRow {
			codes = append(codes, code.Code)
		}
	}
	return codes, nil
}

// cargoCode — код code в передаче логиста cargoID (как условие cargoCodes репозитория); cargoID 0 — любой код.
func (r *markingRepository) cargoCode(code string, cargoID int64) bool {
	id := r.shipped[code]
	return cargoID == 0 || id != 0 && r.shipments[id-1].CargoID == cargoID
}

// heldCode — с кодом code сейчас работает логист или импортёр holderID, как markingHeldCodes репозитория; 0 — любой код.
func (r *markingRepository) heldCode(code string, holderID int64) bool {
	if holderID == 0 {
		return true
	}
	accepted := false
	if id := r.importerShipped[code]; id != 0 {
		bill := r.importerShipments[id-1]
		if bill.ImporterID == holderID {
			return true
		}
		accepted = bill.Status == repository.MarkingShipmentAccepted
	}
	return r.cargoCode(code, holderID) && !accepted
}

// applied — хоть у одной строки заказа отметка «Коды нанесены», как markingApplied репозитория.
func (r *markingRepository) applied(file *repository.MarkingFile) bool {
	var rows []marking.Row
	return json.Unmarshal(file.TableRows, &rows) == nil && slices.ContainsFunc(rows, func(row marking.Row) bool { return row.Applied })
}

func (r *markingRepository) MarkingRowsCodes(_ context.Context, fileID int64, rows []int, holderID int64) (map[int][]string, error) {
	codes := map[int][]string{}
	for _, code := range r.codes {
		if code.FileID == fileID && slices.Contains(rows, code.SourceRow) && r.heldCode(code.Code, holderID) {
			codes[code.SourceRow] = append(codes[code.SourceRow], code.Code)
		}
	}
	return codes, nil
}

// MarkMarkingReturned — как транзакция репозитория: только если заказ на модерации, иначе ErrMarkingNotSent, и ни один его
// код не в передаче — иначе ErrMarkingCodesShipped, и нет отметок «Коды нанесены» — иначе ErrMarkingApplied.
// beforeReturned (если задан) выполняется перед проверкой — «пока шёл возврат».
func (r *markingRepository) MarkMarkingReturned(_ context.Context, id int64) error {
	if r.beforeReturned != nil {
		r.beforeReturned()
	}
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if file.SentCount == 0 {
		return repository.ErrMarkingNotSent
	}
	if r.shippedIn(id, func(repository.MarkingCode) bool { return true }) {
		return repository.ErrMarkingCodesShipped
	}
	if r.applied(file) {
		return repository.ErrMarkingApplied
	}
	now := time.Now()
	file.SentCount, file.ReturnedAt, file.MarksOpenedAt = 0, &now, nil
	closeRequests(file)
	return nil
}

func (r *markingRepository) MarkingFile(_ context.Context, id int64) (repository.MarkingFile, error) {
	file, err := r.file(id)
	if err != nil {
		return repository.MarkingFile{}, err
	}
	out := *file
	out.CreatedByName, out.CreatedByRole, out.AssigneeName = r.userName(file.CreatedBy), r.role(file.CreatedBy), r.userName(file.AssigneeID)
	out.ClientName, out.HolderID, out.ClientNoLogin = r.userName(file.ClientID), r.holder(file), r.noLogin(file)
	return out, nil
}

// MarkingFileCheckState — как SELECT репозитория: только checked_at, checked_rows, remarks, rules_applied_at, marks_opened_at.
func (r *markingRepository) MarkingFileCheckState(_ context.Context, id int64) (repository.MarkingFile, error) {
	file, err := r.file(id)
	if err != nil {
		return repository.MarkingFile{}, err
	}
	return repository.MarkingFile{CheckedAt: file.CheckedAt, CheckedRows: file.CheckedRows, Remarks: file.Remarks, RulesAppliedAt: file.RulesAppliedAt,
		MarksOpenedAt: file.MarksOpenedAt}, nil
}

// SaveMarkingTable — как условный UPDATE репозитория: только на том же листе, пустая таблица — только поверх пустой,
// unsent — только неотправленный на модерацию заказ, UpdatedAt не ноль — только если заказ не менялся с чтения.
func (r *markingRepository) SaveMarkingTable(_ context.Context, in *repository.MarkingFile, withRemarks, unsent bool) error {
	file, err := r.file(in.ID)
	if err != nil {
		return err
	}
	if file.Sheet != in.Sheet {
		return repository.ErrMarkingSheetChanged
	}
	if in.RowCount == 0 && file.RowCount > 0 {
		return repository.ErrMarkingTableNotEmpty
	}
	if !in.UpdatedAt.IsZero() && !file.UpdatedAt.Equal(in.UpdatedAt) {
		return repository.ErrMarkingChanged
	}
	if unsent && file.SentCount > 0 {
		return repository.ErrMarkingSent
	}
	file.TableRows, file.RowCount, file.ReadyCount, file.AskCount = in.TableRows, in.RowCount, in.ReadyCount, in.AskCount
	file.CheckedCount = in.CheckedCount
	setCheckedRows(file, in)
	file.EditAskedCount, file.EditOpenCount = in.EditAskedCount, in.EditOpenCount
	file.ProcessingCount, file.ReceivedCount, file.RejectedCount = in.ProcessingCount, in.ReceivedCount, in.RejectedCount
	if in.ReceivedCount == 0 {
		file.MarksOpenedAt = nil
	}
	r.openReady(file)
	if withRemarks {
		file.Remarks, file.RemarkCount = in.Remarks, in.RemarkCount
	}
	file.UpdatedAt = time.Now()
	return nil
}

// ReplaceMarkingSheet — как условный UPDATE репозитория: только пока у строк нет кодов.
func (r *markingRepository) ReplaceMarkingSheet(_ context.Context, in *repository.MarkingFile) error {
	if r.beforeSheet != nil {
		r.beforeSheet()
	}
	file, err := r.file(in.ID)
	if err != nil {
		return err
	}
	if file.ReceivedCount > 0 {
		return repository.ErrMarkingReceived
	}
	if r.shippedIn(in.ID, func(repository.MarkingCode) bool { return true }) {
		return repository.ErrMarkingCodesShipped
	}
	file.Sheets, file.Sheet, file.TableRows = in.Sheets, in.Sheet, in.TableRows
	file.RowCount, file.ReadyCount, file.AskCount = in.RowCount, in.ReadyCount, in.AskCount
	file.Remarks, file.RemarkCount, file.CheckCount, file.CheckAI = repository.JSON("[]"), 0, 0, repository.JSON("{}")
	file.CheckedAt, file.CheckedCount, file.CheckedRows = nil, 0, nil
	if file.SentCount > 0 && file.AssigneeID != nil {
		file.ReturnedAt = new(time.Now())
	}
	file.SentCount, file.ProcessingCount, file.ReceivedCount, file.RejectedCount, file.RulesAppliedAt = 0, 0, 0, 0, nil
	file.EditAskedCount, file.EditOpenCount, file.RowsAsked, file.RowsNote = 0, 0, 0, ""
	file.MarksOpenedAt = nil
	// Как транзакция репозитория: коды прежнего листа удаляются той же записью.
	r.codes = slices.DeleteFunc(r.codes, func(c repository.MarkingCode) bool { return c.FileID == in.ID })
	return nil
}

// SaveMarkingCheck — как условный UPDATE репозитория: только на том же листе.
func (r *markingRepository) SaveMarkingCheck(_ context.Context, in *repository.MarkingFile) error {
	file, err := r.file(in.ID)
	if err != nil {
		return err
	}
	if file.Sheet != in.Sheet {
		return repository.ErrMarkingSheetChanged
	}
	now := time.Now()
	file.Remarks, file.RemarkCount, file.CheckCount, file.CheckAI, file.CheckedAt = in.Remarks, in.RemarkCount, in.CheckCount, in.CheckAI, &now
	file.CheckedRows, file.CheckedCount = in.CheckedRows, in.CheckedCount
	return nil
}

// MarkMarkingRulesApplied — как условный UPDATE репозитория: только на том же листе.
func (r *markingRepository) MarkMarkingRulesApplied(_ context.Context, id int64, sheet string) error {
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if file.Sheet != sheet {
		return repository.ErrMarkingSheetChanged
	}
	now := time.Now()
	file.RulesAppliedAt = &now
	return nil
}

func (r *markingRepository) DeleteMarkingFile(_ context.Context, id, by, actor int64) error {
	if r.beforeDelete != nil {
		r.beforeDelete()
	}
	file, err := r.file(id)
	if err != nil {
		return err
	}
	if by != 0 && (file.CreatedBy == nil || *file.CreatedBy != by) {
		return repository.ErrMarkingOwnerChanged
	}
	// Как каскад на marking_codes с триггером: код в передаче не даёт удалить заказ.
	if r.shippedIn(id, func(repository.MarkingCode) bool { return true }) {
		return repository.ErrMarkingCodesShipped
	}
	if by != 0 && r.applied(file) { // администратору отметка не мешает
		return repository.ErrMarkingApplied
	}
	delete(r.files, id)
	if r.deletedBy == nil {
		r.deletedBy = map[int64]int64{}
	}
	r.deletedBy[id] = actor
	return nil
}

// Склад и передачи кодов карго — в памяти, как SQL marking_shipments.go.

// MarkingStock — как SQL репозитория: коды заказов клиента, открытых ему, и коды в передачах (у закрытых — только
// они); новые заказы сверху, внутри — по строке.
func (r *markingRepository) MarkingStock(_ context.Context, clientID int64) ([]repository.MarkingStockRow, error) {
	type key struct {
		file int64
		row  int
	}
	counts := map[key]*repository.MarkingStockRow{}
	for _, code := range r.codes {
		file, ok := r.files[code.FileID]
		shipment := r.shipped[code.Code]
		if !ok || !sameID(r.holder(file), &clientID) || file.MarksOpenedAt == nil && shipment == 0 {
			continue
		}
		row := counts[key{code.FileID, code.SourceRow}]
		if row == nil {
			row = &repository.MarkingStockRow{FileID: file.ID, FileName: file.Name, FileCreatedAt: file.CreatedAt, SourceRow: code.SourceRow}
			counts[key{code.FileID, code.SourceRow}] = row
		}
		switch {
		case shipment == 0:
			row.Stock++
		case !r.cargoAccepted[code.Code]:
			row.Sent++
		default:
			row.Accepted++
		}
	}
	rows := []repository.MarkingStockRow{}
	for _, row := range counts {
		rows = append(rows, *row)
	}
	slices.SortFunc(rows, func(a, b repository.MarkingStockRow) int {
		if a.FileID != b.FileID {
			return int(b.FileID - a.FileID)
		}
		return a.SourceRow - b.SourceRow
	})
	return rows, nil
}

// MarkingStockCells — как SQL репозитория: по строке таблиц заказов ids — значения ячеек nameKey, article, sizes (строка
// с одним sourceRow дважды — последняя).
func (r *markingRepository) MarkingStockCells(_ context.Context, ids []int64, nameKey string) ([]repository.MarkingStockCells, error) {
	cells := []repository.MarkingStockCells{}
	for _, id := range ids {
		file, ok := r.files[id]
		if !ok {
			continue
		}
		var rows []marking.Row
		if err := json.Unmarshal(file.TableRows, &rows); err != nil {
			return nil, err
		}
		for _, row := range rows {
			cells = slices.DeleteFunc(cells, func(c repository.MarkingStockCells) bool { return c.FileID == id && c.SourceRow == row.SourceRow })
			cells = append(cells, repository.MarkingStockCells{FileID: id, SourceRow: row.SourceRow, Name: row.Cells[nameKey].Value,
				Article: row.Cells["article"].Value, Sizes: row.Cells["sizes"].Value})
		}
	}
	return cells, nil
}

// MarkingOrderBoxes — как SQL репозитория: по строке таблиц заказов ids — клиент заказа, номер строки и «Коробок»; заказ
// без строк — одной строкой с SourceRow 0.
func (r *markingRepository) MarkingOrderBoxes(_ context.Context, ids []int64) ([]repository.MarkingOrderBox, error) {
	boxes := []repository.MarkingOrderBox{}
	for _, id := range ids {
		file, ok := r.files[id]
		if !ok {
			continue
		}
		var rows []marking.Row
		if err := json.Unmarshal(file.TableRows, &rows); err != nil {
			return nil, err
		}
		if len(rows) == 0 {
			rows = []marking.Row{{}}
		}
		for _, row := range rows {
			boxes = append(boxes, repository.MarkingOrderBox{FileID: id, ClientName: r.userName(file.ClientID), SourceRow: row.SourceRow,
				BoxNo: row.BoxNo, Boxes: row.Cells["boxes"].Value})
		}
	}
	return boxes, nil
}

// MarkingCargos — как SQL репозитория: действующие карго из users по имени (или email).
func (r *markingRepository) MarkingCargos(context.Context) ([]repository.MarkingCargo, error) {
	cargos := []repository.MarkingCargo{}
	for _, id := range slices.Sorted(maps.Keys(r.users)) {
		if user := r.users[id]; user.Role == repository.RoleCargo && user.DisabledAt == nil {
			cargos = append(cargos, repository.MarkingCargo{ID: id, Name: r.userName(&id)})
		}
	}
	slices.SortStableFunc(cargos, func(a, b repository.MarkingCargo) int { return strings.Compare(a.Name, b.Name) })
	return cargos, nil
}

// CreateMarkingShipment — как транзакция репозитория: карго уже не действующий карго — ErrMarkingCargoGone; ключ
// requestKey уже у передачи клиента — ErrMarkingShipmentKeyTaken; каждой позиции — count самых ранних свободных кодов строки своего открытого заказа
// клиента; не хватает — *MarkingStockShortError по всем таким позициям (по заказу и строке), ничего не записано. id
// передачи — её номер в shipments.
func (r *markingRepository) CreateMarkingShipment(_ context.Context, clientID, cargoID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if hook := r.beforeShipment; hook != nil {
		r.beforeShipment = nil
		hook()
	}
	if cargo, ok := r.users[cargoID]; !ok || cargo.Role != repository.RoleCargo || cargo.DisabledAt != nil {
		return 0, repository.ErrMarkingCargoGone
	}
	return r.addShipment(clientID, cargoID, requestKey, items)
}

// CreateMarkingDirectShipment — как транзакция репозитория: передача и накладная импортёру, обе приняты, коды — у импортёра.
func (r *markingRepository) CreateMarkingDirectShipment(_ context.Context, clientID, importerID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if r.role(&importerID) != repository.RoleImporter {
		return 0, repository.ErrMarkingImporterGone
	}
	id, err := r.addShipment(clientID, importerID, requestKey, items)
	if err != nil {
		return 0, err
	}
	now, stored, bill := time.Now(), &r.shipments[id-1], int64(len(r.importerShipments)+1)
	encoded, _ := json.Marshal(items)
	r.importerShipments = append(r.importerShipments, repository.MarkingImporterShipment{ID: bill, CargoID: importerID, ImporterID: importerID,
		Status: repository.MarkingShipmentAccepted, CodeCount: stored.CodeCount, CreatedAt: now, DecidedAt: &now, Items: encoded, Direct: true})
	stored.Status, stored.DecidedAt, stored.DirectID = repository.MarkingShipmentAccepted, &now, &bill
	stored.Items = []byte(strings.ReplaceAll(string(stored.Items), `"status":"sent"`, `"status":"accepted"`))
	for code, shipment := range r.shipped {
		if shipment == id {
			if r.importerShipped == nil {
				r.importerShipped = map[string]int64{}
			}
			if r.cargoAccepted == nil {
				r.cargoAccepted = map[string]bool{}
			}
			r.importerShipped[code], r.cargoAccepted[code] = bill, true
		}
	}
	return id, nil
}

// addShipment — запись передачи и отметка её кодов: общее у передач логистике и без неё.
func (r *markingRepository) addShipment(clientID, cargoID int64, requestKey string, items []repository.MarkingShipmentItem) (int64, error) {
	if requestKey != "" {
		if _, err := r.MarkingShipmentByKey(context.Background(), clientID, requestKey); err == nil {
			return 0, repository.ErrMarkingShipmentKeyTaken
		}
	}
	ordered := slices.Clone(items)
	slices.SortFunc(ordered, func(a, b repository.MarkingShipmentItem) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	var picked [][]string
	var short []repository.MarkingStockShort
	total := 0
	for _, item := range ordered {
		file, ok := r.files[item.FileID]
		var free []string
		for _, code := range r.codes {
			if ok && sameID(r.holder(file), &clientID) && file.MarksOpenedAt != nil && code.FileID == item.FileID &&
				code.SourceRow == item.SourceRow && r.shipped[code.Code] == 0 && len(free) < item.Count {
				free = append(free, code.Code)
			}
		}
		if len(free) != item.Count {
			short = append(short, repository.MarkingStockShort{FileID: item.FileID, SourceRow: item.SourceRow, Stock: len(free)})
		}
		picked = append(picked, free)
		total += item.Count
	}
	if short != nil {
		return 0, &repository.MarkingStockShortError{Short: short}
	}
	items = slices.Clone(items)
	for i := range items {
		items[i].Status = repository.MarkingShipmentSent
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return 0, err
	}
	id := int64(len(r.shipments) + 1)
	if r.shipped == nil {
		r.shipped = map[string]int64{}
	}
	for _, codes := range picked {
		for _, code := range codes {
			r.shipped[code] = id
			delete(r.cargoAccepted, code) // как cargo_accepted = false в репозитории
		}
	}
	shipment := repository.MarkingShipment{ID: id, Status: repository.MarkingShipmentSent, ClientID: clientID, CargoID: cargoID,
		CodeCount: total, CreatedAt: time.Now(), Items: encoded}
	if requestKey != "" {
		shipment.RequestKey = &requestKey
	}
	r.shipments = append(r.shipments, shipment)
	return id, nil
}

// MarkingShipmentByKey — как SQL репозитория: передача клиента с ключом запроса; нет — ErrNotFound.
func (r *markingRepository) MarkingShipmentByKey(_ context.Context, clientID int64, key string) (repository.MarkingShipment, error) {
	for i := range r.shipments {
		if stored := r.shipments[i]; stored.ClientID == clientID && stored.RequestKey != nil && *stored.RequestKey == key {
			shipment, _ := r.shipment(stored.ID)
			return shipment, nil
		}
	}
	return repository.MarkingShipment{}, repository.ErrNotFound
}

// shipment — передача id с именами клиента и карго, как в запросах репозитория (удалённого карго — сохранённое имя).
func (r *markingRepository) shipment(id int64) (repository.MarkingShipment, bool) {
	if id < 1 || id > int64(len(r.shipments)) {
		return repository.MarkingShipment{}, false
	}
	out := r.shipments[id-1]
	if out.ID == 0 {
		return out, false // удалена отзывом последней строки (RecallMarkingShipmentRows)
	}
	out.ClientName, out.CargoName = r.userName(&out.ClientID), r.userName(&out.CargoID)
	if out.CargoDeleted = out.CargoDeletedName != nil; out.CargoDeleted {
		out.CargoName = *out.CargoDeletedName
	}
	if out.DirectID != nil {
		out.CargoName = repository.MarkingNoCargo
	}
	return out, true
}

func (r *markingRepository) MarkingShipments(_ context.Context, userID int64, cargo bool) ([]repository.MarkingShipment, error) {
	shipments := []repository.MarkingShipment{}
	for i := len(r.shipments); i > 0; i-- {
		shipment, _ := r.shipment(int64(i))
		if !cargo && shipment.ClientID == userID || cargo && shipment.CargoID == userID {
			shipments = append(shipments, shipment)
		}
	}
	return shipments, nil
}

// MarkingFileShipments — как SQL репозитория: передачи со строками заказа fileID, новые сверху.
func (r *markingRepository) MarkingFileShipments(_ context.Context, fileID int64) ([]repository.MarkingShipment, error) {
	shipments := []repository.MarkingShipment{}
	for i := len(r.shipments); i > 0; i-- {
		shipment, _ := r.shipment(int64(i))
		var items []repository.MarkingShipmentItem
		if err := json.Unmarshal(shipment.Items, &items); err != nil {
			return nil, err
		}
		if slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool { return item.FileID == fileID }) {
			shipments = append(shipments, shipment)
		}
	}
	return shipments, nil
}

func (r *markingRepository) MarkingShipment(_ context.Context, id int64) (repository.MarkingShipment, error) {
	if shipment, ok := r.shipment(id); ok {
		return shipment, nil
	}
	return repository.MarkingShipment{}, repository.ErrNotFound
}

// shipmentRowKeys — строки rows без Count: так их сравнивают с позициями передачи, как ключ map в репозитории.
func shipmentRowKeys(rows []repository.MarkingShipmentRow) []repository.MarkingShipmentRow {
	keys := make([]repository.MarkingShipmentRow, len(rows))
	for i, row := range rows {
		keys[i] = repository.MarkingShipmentRow{FileID: row.FileID, SourceRow: row.SourceRow}
	}
	return keys
}

// DecideMarkingShipmentRows — как транзакция репозитория: только своя ждущая приёмки; строки rows (пусто — все ждущие)
// принимаются (коды — cargoAccepted) или отклоняются (коды — на склад); снимок items и итог передачи — по строкам.
// Count строки больше 0 и не равен позиции — ErrMarkingShipmentRowChanged.
func (r *markingRepository) DecideMarkingShipmentRows(_ context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow, accept bool, note string) error {
	return r.decideShipmentRows(id, cargoID, rows, nil, accept, note)
}

// AcceptMarkingShipmentMissing — как транзакция репозитория: приёмка строк rows, коды недостачи missing — на склад
// клиента, позиция — accepted с Missing, MissingBoxes и причиной; коды уже не в передаче или это вся строка —
// ErrMarkingShipmentRowChanged.
func (r *markingRepository) AcceptMarkingShipmentMissing(_ context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow, missing []repository.MarkingShipmentMissing, note string) error {
	return r.decideShipmentRows(id, cargoID, rows, missing, true, note)
}

// UndoMarkingShipmentRows — как транзакция репозитория: принятые строки rows снова ждут (count — без недостачи),
// передача — sent. Нет или чужая — ErrNotFound, строки нет — ErrMarkingShipmentRowMissing, не принята —
// ErrMarkingShipmentRowNotAccepted, код у импортёра — ErrMarkingShipmentRowAtImporter; ничего не изменено.
func (r *markingRepository) UndoMarkingShipmentRows(_ context.Context, id, cargoID int64, rows []repository.MarkingShipmentRow) error {
	shipment, ok := r.shipment(id)
	if !ok || shipment.CargoID != cargoID {
		return repository.ErrNotFound
	}
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return err
	}
	keys := shipmentRowKeys(rows)
	for _, key := range keys {
		i := slices.IndexFunc(items, func(item repository.MarkingShipmentItem) bool {
			return item.FileID == key.FileID && item.SourceRow == key.SourceRow
		})
		switch {
		case i < 0:
			return repository.ErrMarkingShipmentRowMissing
		case items[i].Status != repository.MarkingShipmentAccepted:
			return repository.ErrMarkingShipmentRowNotAccepted
		}
	}
	undone := func(code repository.MarkingCode) bool {
		return r.shipped[code.Code] == id && slices.Contains(keys, repository.MarkingShipmentRow{FileID: code.FileID, SourceRow: code.SourceRow})
	}
	if slices.ContainsFunc(r.codes, func(code repository.MarkingCode) bool { return undone(code) && r.importerShipped[code.Code] != 0 }) {
		return repository.ErrMarkingShipmentRowAtImporter
	}
	for _, code := range r.codes {
		if undone(code) {
			delete(r.cargoAccepted, code.Code)
		}
	}
	stored := &r.shipments[id-1]
	for i, item := range items {
		if slices.Contains(keys, repository.MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}) {
			items[i] = item.Undecided()
			items[i].Status = repository.MarkingShipmentSent
			items[i].Count -= item.Missing
			stored.CodeCount -= item.Missing
		}
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return err
	}
	stored.Items, stored.Status, stored.DecidedAt, stored.Note = encoded, repository.MarkingShipmentSent, nil, ""
	return nil
}

// decideShipmentRows — DecideMarkingShipmentRows и AcceptMarkingShipmentMissing.
func (r *markingRepository) decideShipmentRows(id, cargoID int64, rows []repository.MarkingShipmentRow, missing []repository.MarkingShipmentMissing, accept bool, note string) error {
	shipment, ok := r.shipment(id)
	if !ok || shipment.CargoID != cargoID {
		return repository.ErrNotFound
	}
	if shipment.Status != repository.MarkingShipmentSent {
		return repository.ErrMarkingShipmentDecided
	}
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return err
	}
	var picked []int
	keys := shipmentRowKeys(rows)
	for i, item := range items {
		want := len(rows) == 0 && item.Status == repository.MarkingShipmentSent ||
			slices.Contains(keys, repository.MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow})
		if want && item.Status != repository.MarkingShipmentSent {
			return repository.ErrMarkingShipmentRowDecided
		}
		if want {
			picked = append(picked, i)
		}
	}
	if len(rows) == 0 && len(picked) == 0 {
		return repository.ErrMarkingShipmentDecided
	}
	for _, row := range rows {
		if !slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool {
			return item.FileID == row.FileID && item.SourceRow == row.SourceRow
		}) {
			return repository.ErrMarkingShipmentRowMissing
		}
	}
	// Count строки (больше 0) не совпал с позицией — клиент изменил строку: ничего не изменено.
	for _, row := range rows {
		i := slices.IndexFunc(items, func(item repository.MarkingShipmentItem) bool {
			return item.FileID == row.FileID && item.SourceRow == row.SourceRow
		})
		if row.Count > 0 && row.Count != items[i].Count {
			return repository.ErrMarkingShipmentRowChanged
		}
	}
	for _, m := range missing {
		i := slices.IndexFunc(items, func(item repository.MarkingShipmentItem) bool {
			return item.FileID == m.FileID && item.SourceRow == m.SourceRow
		})
		if len(m.Codes) == 0 || len(m.Codes) >= items[i].Count || slices.ContainsFunc(m.Codes, func(code string) bool { return r.shipped[code] != id }) {
			return repository.ErrMarkingShipmentRowChanged
		}
	}
	status, itemNote := repository.MarkingShipmentAccepted, ""
	if !accept {
		status, itemNote = repository.MarkingShipmentRejected, note
	}
	if r.cargoAccepted == nil {
		r.cargoAccepted = map[string]bool{}
	}
	now := time.Now()
	for _, i := range picked {
		items[i].Status, items[i].Note, items[i].DecidedAt = status, itemNote, &now
		for _, m := range missing {
			if m.FileID == items[i].FileID && m.SourceRow == items[i].SourceRow {
				items[i].Note, items[i].Missing, items[i].MissingBoxes = note, len(m.Codes), m.Boxes
				for _, code := range m.Codes {
					delete(r.shipped, code)
				}
			}
		}
		for _, code := range r.codes {
			if code.FileID == items[i].FileID && code.SourceRow == items[i].SourceRow && r.shipped[code.Code] == id {
				if accept {
					r.cargoAccepted[code.Code] = true
				} else {
					delete(r.shipped, code.Code)
				}
			}
		}
	}
	stored := &r.shipments[id-1]
	encoded, err := json.Marshal(items)
	if err != nil {
		return err
	}
	stored.Items = encoded
	pending := slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool { return item.Status == repository.MarkingShipmentSent })
	if !pending {
		stored.Status, stored.DecidedAt = repository.MarkingShipmentAccepted, &now
		if !slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool {
			return item.Status == repository.MarkingShipmentAccepted
		}) {
			stored.Status, stored.Note = repository.MarkingShipmentRejected, note
		}
	}
	return nil
}

// AddMarkingShipmentItems — как транзакция репозитория: только своя ждущая приёмки передача (нет или чужая —
// ErrNotFound, решена — ErrMarkingShipmentDecided); строка, уже решённая в ней, — ErrMarkingShipmentRowDecided; каждой
// позиции — count самых ранних свободных кодов строки своего открытого заказа клиента, не хватает —
// *MarkingStockShortError по всем таким позициям, ничего не записано. Ждущей строке — плюс count, новой — позиция sent.
func (r *markingRepository) AddMarkingShipmentItems(_ context.Context, id, clientID int64, add []repository.MarkingShipmentItem) error {
	shipment, ok := r.shipment(id)
	if !ok || shipment.ClientID != clientID {
		return repository.ErrNotFound
	}
	if shipment.Status != repository.MarkingShipmentSent {
		return repository.ErrMarkingShipmentDecided
	}
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return err
	}
	at := func(item repository.MarkingShipmentItem) int {
		return slices.IndexFunc(items, func(x repository.MarkingShipmentItem) bool {
			return x.FileID == item.FileID && x.SourceRow == item.SourceRow
		})
	}
	for _, item := range add {
		if i := at(item); i >= 0 && items[i].Status != repository.MarkingShipmentSent {
			return repository.ErrMarkingShipmentRowDecided
		}
	}
	ordered := slices.Clone(add)
	slices.SortFunc(ordered, func(a, b repository.MarkingShipmentItem) int {
		return cmp.Or(cmp.Compare(a.FileID, b.FileID), cmp.Compare(a.SourceRow, b.SourceRow))
	})
	var picked []string
	var short []repository.MarkingStockShort
	for _, item := range ordered {
		file, ok := r.files[item.FileID]
		var free []string
		for _, code := range r.codes {
			if ok && sameID(r.holder(file), &clientID) && file.MarksOpenedAt != nil && code.FileID == item.FileID &&
				code.SourceRow == item.SourceRow && r.shipped[code.Code] == 0 && len(free) < item.Count {
				free = append(free, code.Code)
			}
		}
		if len(free) != item.Count {
			short = append(short, repository.MarkingStockShort{FileID: item.FileID, SourceRow: item.SourceRow, Stock: len(free)})
		}
		picked = append(picked, free...)
	}
	if short != nil {
		return &repository.MarkingStockShortError{Short: short}
	}
	stored := &r.shipments[id-1]
	for _, item := range add {
		if i := at(item); i >= 0 {
			items[i].Count += item.Count
		} else {
			item.Status = repository.MarkingShipmentSent
			items = append(items, item)
		}
		stored.CodeCount += item.Count
	}
	for _, code := range picked {
		r.shipped[code] = id
		delete(r.cargoAccepted, code)
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return err
	}
	now := time.Now()
	stored.Items, stored.ChangedAt = encoded, &now
	return nil
}

// RecallMarkingShipmentRows — как транзакция репозитория: клиент убирает ждущие строки rows своей передачи — их коды на
// склад, позиции из снимка, code_count — минус их count. Нет или чужая — ErrNotFound, решена —
// ErrMarkingShipmentDecided, строки нет — ErrMarkingShipmentRowMissing, строка решена — ErrMarkingShipmentRowDecided,
// ничего не изменено. Строк не осталось — передача удалена (deleted; в shipments — пустая запись с ID 0, чтобы номера
// остальных не сдвинулись); остались только решённые — итог передачи, как у решения последней строки.
func (r *markingRepository) RecallMarkingShipmentRows(_ context.Context, id, clientID int64, rows []repository.MarkingShipmentRow) (bool, error) {
	shipment, ok := r.shipment(id)
	if !ok || shipment.ClientID != clientID {
		return false, repository.ErrNotFound
	}
	if shipment.Status != repository.MarkingShipmentSent {
		return false, repository.ErrMarkingShipmentDecided
	}
	var items []repository.MarkingShipmentItem
	if err := json.Unmarshal(shipment.Items, &items); err != nil {
		return false, err
	}
	for _, row := range rows {
		i := slices.IndexFunc(items, func(item repository.MarkingShipmentItem) bool {
			return item.FileID == row.FileID && item.SourceRow == row.SourceRow
		})
		switch {
		case i < 0:
			return false, repository.ErrMarkingShipmentRowMissing
		case items[i].Status != repository.MarkingShipmentSent:
			return false, repository.ErrMarkingShipmentRowDecided
		}
	}
	stored := &r.shipments[id-1]
	keys := shipmentRowKeys(rows)
	items = slices.DeleteFunc(items, func(item repository.MarkingShipmentItem) bool {
		if !slices.Contains(keys, repository.MarkingShipmentRow{FileID: item.FileID, SourceRow: item.SourceRow}) {
			return false
		}
		stored.CodeCount -= item.Count
		return true
	})
	for _, code := range r.codes {
		if r.shipped[code.Code] == id && slices.Contains(keys, repository.MarkingShipmentRow{FileID: code.FileID, SourceRow: code.SourceRow}) {
			delete(r.shipped, code.Code)
		}
	}
	if len(items) == 0 {
		r.shipments[id-1] = repository.MarkingShipment{Items: repository.JSON("[]")}
		return true, nil
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return false, err
	}
	now := time.Now()
	stored.Items, stored.ChangedAt = encoded, &now
	if !slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool { return item.Status == repository.MarkingShipmentSent }) {
		stored.Status, stored.DecidedAt = repository.MarkingShipmentAccepted, &now
		if !slices.ContainsFunc(items, func(item repository.MarkingShipmentItem) bool {
			return item.Status == repository.MarkingShipmentAccepted
		}) {
			stored.Status, stored.Note = repository.MarkingShipmentRejected, items[len(items)-1].Note
		}
	}
	return false, nil
}

// MarkingShipmentCodes — коды передачи по заказу, строке и порядку выдачи.
func (r *markingRepository) MarkingShipmentCodes(_ context.Context, id int64) ([]repository.MarkingCode, error) {
	codes := []repository.MarkingCode{}
	for _, code := range r.codes {
		if r.shipped[code.Code] == id {
			codes = append(codes, code)
		}
	}
	slices.SortStableFunc(codes, func(a, b repository.MarkingCode) int {
		if a.FileID != b.FileID {
			return int(a.FileID - b.FileID)
		}
		return a.SourceRow - b.SourceRow
	})
	return codes, nil
}

func (r *markingRepository) MarkingRowsShipped(_ context.Context, fileID int64, rows []int) (bool, error) {
	return r.shippedIn(fileID, func(c repository.MarkingCode) bool { return slices.Contains(rows, c.SourceRow) }), nil
}

// MarkingCodePaths — как SQL репозитория: по номеру строки файла fileID путь её кодов; строк без кодов в передачах
// карго нет; cargoID > 0 — только коды логиста cargoID (cargoCode).
func (r *markingRepository) MarkingCodePaths(_ context.Context, fileID, cargoID int64) (map[int]repository.MarkingRowCodePath, error) {
	paths := map[int]repository.MarkingRowCodePath{}
	for _, c := range r.codes {
		if c.FileID != fileID || r.shipped[c.Code] == 0 || !r.cargoCode(c.Code, cargoID) {
			continue
		}
		path := paths[c.SourceRow]
		path.Shipped++
		if r.cargoAccepted[c.Code] {
			path.Accepted++
		}
		id := r.importerShipped[c.Code]
		path.ImporterBills, path.ClientBills = addBill(path.ImporterBills, id), addBill(path.ClientBills, r.clientShipped[c.Code])
		if id != 0 && r.importerShipments[id-1].Status == repository.MarkingShipmentAccepted {
			path.Importer++
			file, importer := r.files[fileID], r.importerShipments[id-1].ImporterID
			if (file.AssigneeID == nil || *file.AssigneeID != importer) && (file.CreatedBy == nil || *file.CreatedBy != importer) {
				path.Holder = r.addImporter(path.Holder, id)
			}
		}
		if r.circulated[c.Code] != 0 {
			path.Circulated++
		}
		switch {
		case r.waitsClient(c.Code):
			path.ClientWaiting++
			if r.otherRecipient(c) != "" {
				path.OtherWaiting++
			}
		case r.handed[c.Code] != 0:
			path.Handed++
		}
		path.Recipient = addName(path.Recipient, r.otherRecipient(c))
		paths[c.SourceRow] = path
	}
	return paths, nil
}

// MarkingRowsProgress — как SQL репозитория: по заказу строк, у которых все коды и часть кодов в передачах карго, у
// импортёра, введены в оборот и переданы клиенту, и все коды — без логистики (Direct); заказов без строк в передачах карго нет; cargoID > 0 — по кодам
// логиста cargoID, «всего» — тоже по его кодам строки (0 — по всем).
func (r *markingRepository) MarkingRowsProgress(ctx context.Context, fileIDs []int64, cargoID int64) (map[int64]repository.MarkingRowsProgress, error) {
	counts := map[int64]repository.MarkingRowsProgress{}
	for _, id := range fileIDs {
		total, direct := map[int]int{}, map[int]int{}
		for _, c := range r.codes {
			if c.FileID == id && r.cargoCode(c.Code, cargoID) {
				total[c.SourceRow]++
				if shipment := r.shipped[c.Code]; shipment != 0 && r.shipments[shipment-1].DirectID != nil {
					direct[c.SourceRow]++
				}
			}
		}
		paths, _ := r.MarkingCodePaths(ctx, id, cargoID)
		for row, path := range paths {
			count := counts[id]
			add := func(n int, full, part *int) {
				switch {
				case n == total[row]:
					*full++
				case n > 0:
					*part++
				}
			}
			add(path.Shipped, &count.Shipped, &count.ShippedPart)
			add(path.Accepted, &count.Accepted, &count.AcceptedPart)
			add(path.Importer, &count.Importer, &count.ImporterPart)
			add(path.Circulated, &count.Circulated, &count.CirculatedPart)
			add(path.Handed, &count.Handed, &count.HandedPart)
			if path.ClientWaiting > path.OtherWaiting {
				count.ClientWaiting++
			}
			if direct[row] == total[row] {
				count.Direct++
			}
			counts[id] = count
		}
	}
	return counts, nil
}

// MarkingRowsApplied — как SQL репозитория: по заказу с полученными строками число строк с "applied": true; заказов без
// отметок нет.
func (r *markingRepository) MarkingRowsApplied(_ context.Context, fileIDs []int64) (map[int64]int, error) {
	counts := map[int64]int{}
	for _, id := range fileIDs {
		file, ok := r.files[id]
		if !ok || file.ReceivedCount == 0 {
			continue
		}
		var rows []struct{ Applied bool }
		if err := json.Unmarshal(file.TableRows, &rows); err != nil {
			return nil, err
		}
		for _, row := range rows {
			if row.Applied {
				counts[id]++
			}
		}
	}
	return counts, nil
}

// markingSlot — модель слота; ни один тест не должен до неё дойти (ИИ в тестах не вызывается).
type markingSlot struct {
	name   string
	models []string
	calls  int
}

func (m *markingSlot) Name() string     { return m.name }
func (m *markingSlot) Configured() bool { return false }
func (m *markingSlot) Vision() bool     { return false }
func (m *markingSlot) Models() []string { return m.models }
func (m *markingSlot) AskJSONImages(context.Context, string, string, []string) (string, error) {
	m.calls++
	return "", errors.New("ИИ в тестах не вызывается")
}
func (m *markingSlot) AskJSON(context.Context, string, string) (string, error) {
	m.calls++
	return "", errors.New("ИИ в тестах не вызывается")
}

// markingServer — настоящий сервер и маршруты; вход — сессией сотрудника role ("" — без входа); БД и R2 — в памяти.
func markingServer(role string) (*Server, *markingRepository) {
	server := NewServer(nil, config.Config{SessionCookieName: "test_session", SessionTTL: time.Hour})
	server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: 1, Email: "a@test", Role: role}}, time.Hour)
	repo := &markingRepository{settings: map[string]string{}, files: map[int64]*repository.MarkingFile{}, store: photostore.NewMemory(),
		users: map[int64]repository.User{orderClient: {ID: orderClient, Name: "Клиент заказа", Role: repository.RoleClient},
			orderImporter: {ID: orderImporter, Name: "Импортёр заказа", Role: repository.RoleImporter}}}
	useSlots(server, repo, &markingSlot{name: "first"}, &markingSlot{name: "second"})
	return server, repo
}

// as — сервер маркировок поверх repo, вход — сотрудником id с ролью role.
func as(repo *markingRepository, id int64, role string) *Server {
	server, _ := markingServer(role)
	server.auth = auth.NewAuthService(sessionUser{user: repository.User{ID: id, Email: "b@test", Role: role}}, time.Hour)
	useSlots(server, repo, &markingSlot{name: "first"}, &markingSlot{name: "second"})
	return server
}

// useSlots — сервис маркировок сервера поверх repo с этими слотами ИИ. Фоновый разбор ИИ идёт сразу, в запросе создания.
func useSlots(server *Server, repo *markingRepository, first, second marking.SlotModel, chosen ...marking.SlotModel) {
	server.marking = marking.NewService(repo, repo, repo.store, slotSource(first, second, chosen...))
	server.marking.Background = func(run func()) { run() }
}

// slotSource — источник слотов маркировок: выбранная модель из chosen по имени, иначе модель агента first, second.
func slotSource(first, second marking.SlotModel, chosen ...marking.SlotModel) func(bool, string) marking.SlotModel {
	return func(isFirst bool, model string) marking.SlotModel {
		for _, slot := range chosen {
			if slot.Name() == model {
				return slot
			}
		}
		if isFirst {
			return first
		}
		return second
	}
}

// serveMarking — запрос через настоящий Router. Журнал действий пишется в БД уже после ответа, а БД в тестах нет
// (s.actions nil): панику записи в журнал гасим, код и тело ответа к этому моменту уже записаны.
func serveMarking(server *Server, signedIn bool, request *http.Request) *httptest.ResponseRecorder {
	if signedIn {
		request.AddCookie(&http.Cookie{Name: "test_session", Value: "token"})
	}
	response := httptest.NewRecorder()
	func() {
		defer func() { _ = recover() }()
		server.Router().ServeHTTP(response, request)
	}()
	return response
}

// serveHandler — обработчик напрямую с вошедшим администратором: 204 gin отправляет только после журнала действий,
// а журналу нужна БД.
func serveHandler(method, route, target, body string, handler gin.HandlerFunc) *httptest.ResponseRecorder {
	router := gin.New()
	signedIn := func(c *gin.Context) { c.Set(userContextKey, repository.User{ID: 1, Role: repository.RoleAdmin}) }
	router.Handle(method, route, signedIn, handler)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(method, target, strings.NewReader(body)))
	return response
}

func markingGet(server *Server, target string) *httptest.ResponseRecorder {
	return serveMarking(server, true, httptest.NewRequest(http.MethodGet, target, nil))
}

func markingSend(server *Server, method, target, body string) *httptest.ResponseRecorder {
	return serveMarking(server, true, httptest.NewRequest(method, target, strings.NewReader(body)))
}

var markingRoutes = []struct{ method, path, body string }{
	{http.MethodGet, "/api/marking/files", ""},
	{http.MethodPost, "/api/marking/files", ""},
	{http.MethodGet, "/api/marking/files/1", ""},
	{http.MethodPut, "/api/marking/files/1", `{"sheet":"Sheet1","rows":[]}`},
	{http.MethodDelete, "/api/marking/files/1", ""},
	{http.MethodPost, "/api/marking/files/1/sheet", `{"sheet":"Лист1"}`},
	{http.MethodPost, "/api/marking/files/1/check", ""},
	{http.MethodPost, "/api/marking/files/1/photo-kinds", ""},
	{http.MethodPost, "/api/marking/files/1/photo-names", ""},
	{http.MethodPost, "/api/marking/files/1/rules", ""},
	{http.MethodPost, "/api/marking/files/1/submit", ""},
	{http.MethodPost, "/api/marking/files/1/withdraw", ""},
	{http.MethodGet, "/api/marking/files/1/photos", ""},
	{http.MethodGet, "/api/marking/files/1/photos/2", ""},
	{http.MethodPut, "/api/marking/files/1/stages", `{"rows":[5],"stage":"processing"}`},
	{http.MethodPost, "/api/marking/files/1/rows", ""},
	{http.MethodPost, "/api/marking/files/1/rows-request", `{"count":1}`},
	{http.MethodDelete, "/api/marking/files/1/rows-request", ""},
	{http.MethodPost, "/api/marking/files/1/rows-decision", `{"allow":true}`},
	{http.MethodPost, "/api/marking/files/1/rows/5/edit-request", ""},
	{http.MethodDelete, "/api/marking/files/1/rows/5/edit-request", ""},
	{http.MethodPost, "/api/marking/files/1/rows/5/edit-decision", `{"allow":true}`},
	{http.MethodDelete, "/api/marking/files/1/rows/5/edit-decision", ""},
	{http.MethodPost, "/api/marking/files/1/rows/5/photo", ""},
	{http.MethodGet, "/api/marking/files/1/marks/5", ""},
	{http.MethodGet, "/api/marking/files/1/rows/5/codes.xlsx", ""},
	{http.MethodGet, "/api/marking/files/1/codes.xlsx?rows=5", ""},
	{http.MethodGet, "/api/marking/ai", ""},
	{http.MethodPut, "/api/marking/ai", `{"firstEnabled":true,"secondEnabled":true}`},
	{http.MethodGet, "/api/marking/rules", ""},
	{http.MethodPut, "/api/marking/rules", `{"groups":[]}`},
}

// Маркировки — администратору, импортеру, модератору и клиенту: без входа 401, остальным сотрудникам 403 на настоящих
// маршрутах; данные не меняются.
func TestMarkingRoutesRequireAdmin(t *testing.T) {
	for _, route := range markingRoutes {
		server, _ := markingServer(repository.RoleAdmin)
		response := serveMarking(server, false, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
		if response.Code != http.StatusUnauthorized {
			t.Errorf("без входа %s %s: %d", route.method, route.path, response.Code)
		}
		for _, role := range []string{repository.RoleInvoicer, repository.RoleTranslator, repository.RoleBroker, repository.RoleAccountant} {
			server, repo := markingServer(role)
			id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
			before := *repo.files[id]
			response := serveMarking(server, true, httptest.NewRequest(route.method, route.path, strings.NewReader(route.body)))
			if response.Code != http.StatusForbidden {
				t.Errorf("%s %s %s: %d", role, route.method, route.path, response.Code)
			}
			if len(repo.settings) != 0 || len(repo.files) != 1 || !reflectEqualFile(before, *repo.files[id]) {
				t.Errorf("%s %s %s: изменены данные %v %d", role, route.method, route.path, repo.settings, len(repo.files))
			}
		}
	}
	// Администратор проходит проверку прав на тех же маршрутах.
	server, _ := markingServer(repository.RoleAdmin)
	for _, target := range []string{"/api/marking/ai", "/api/marking/files"} {
		if response := markingGet(server, target); response.Code != http.StatusOK {
			t.Errorf("администратор GET %s: %d %s", target, response.Code, response.Body.String())
		}
	}
	// Импортер, модератор, клиент и поставщик проходят в файлы, но не в настройки ИИ; в правило — только импортер.
	for _, role := range []string{repository.RoleImporter, repository.RoleModerator, repository.RoleClient, repository.RoleSupplier} {
		limited, _ := markingServer(role)
		if response := markingGet(limited, "/api/marking/files"); response.Code != http.StatusOK {
			t.Errorf("%s GET /api/marking/files: %d %s", role, response.Code, response.Body.String())
		}
		if response := markingGet(limited, "/api/marking/ai"); response.Code != http.StatusForbidden {
			t.Errorf("%s GET /api/marking/ai: %d", role, response.Code)
		}
		// Правило маркировок — администратору и импортеру (TestMarkingRules).
		if role == repository.RoleImporter {
			continue
		}
		limited, repo := markingServer(role)
		if response := markingGet(limited, "/api/marking/rules"); response.Code != http.StatusForbidden {
			t.Errorf("%s GET /api/marking/rules: %d", role, response.Code)
		}
		if response := markingSend(limited, http.MethodPut, "/api/marking/rules", `{"groups":[]}`); response.Code != http.StatusForbidden || len(repo.settings) != 0 {
			t.Errorf("%s PUT /api/marking/rules: %d, настройки %v", role, response.Code, repo.settings)
		}
	}
}

func reflectEqualFile(a, b repository.MarkingFile) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return bytes.Equal(left, right)
}

// addFile — файл прямо в память БД (без разбора) на листе Sheet1; rows — таблица JSON, sourceKey — ключ исходника
// ("" — нет).
func addFile(t *testing.T, repo *markingRepository, name, rows, sourceKey string) int64 {
	t.Helper()
	user := int64(1)
	var count []json.RawMessage
	if err := json.Unmarshal([]byte(rows), &count); err != nil {
		t.Fatal(err)
	}
	file := repository.MarkingFile{Name: name, Sheets: repository.JSON(`["Sheet1"]`), Sheet: "Sheet1", TableRows: repository.JSON(rows),
		RowCount: len(count), Remarks: repository.JSON("[]"), CheckAI: repository.JSON("{}"), SourceKey: sourceKey, CreatedBy: &user}
	if err := repo.CreateMarkingFile(context.Background(), &file); err != nil {
		t.Fatal(err)
	}
	return file.ID
}

// rulesApplied — у файлов отметка «Заполнить по правилу»: столбцы правила считаются (как у файлов до миграции 000084).
func rulesApplied(repo *markingRepository, ids ...int64) {
	now := time.Now()
	for _, id := range ids {
		repo.files[id].RulesAppliedAt = &now
	}
}

func multipartRequest(t *testing.T, fileName string, content []byte, sheet string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if fileName != "" {
		part, err := writer.CreateFormFile("file", fileName)
		if err != nil {
			t.Fatal(err)
		}
		part.Write(content)
	}
	if sheet != "" {
		writer.WriteField("sheet", sheet)
	}
	writer.WriteField("clientId", strconv.FormatInt(orderClient, 10))
	writer.WriteField("importerId", strconv.FormatInt(orderImporter, 10))
	writer.Close()
	request := httptest.NewRequest(http.MethodPost, "/api/marking/files", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	return request
}

// fileKeys, listKeys — ключи ответов «файл» и строки списка из задания: frontend читает ровно их.
var (
	fileKeys = []string{"ai", "check", "clientId", "clientName", "clientNoLogin", "clientOrder", "codePath", "createdAt", "createdBy", "createdByName", "fields", "fileName", "free", "hasSource", "id",
		"importerActs", "importerId", "importerName", "marksOpenedAt", "parsing", "photoKinds", "returnedAt", "rows", "rowsAsked", "rowsNote", "rulesApplied", "sent", "sheet", "sheets", "shippedRows", "updatedAt"}
	listKeys = []string{"accepted", "acceptedPart", "aiSkipped", "applied", "ask", "cargoWaiting", "checked", "checkedRows", "circulated", "circulatedPart", "clientId", "clientName", "clientNoLogin", "clientWaiting", "createdAt", "createdBy", "createdByName", "direct", "editAsked", "editOpen", "free",
		"handed", "handedPart", "hasSource", "holdsCodes", "id", "importer", "importerActs", "importerId", "importerName", "importerPart", "importerWaiting", "marksOpened", "name", "parsing", "processing", "ready", "received",
		"rejected", "remarks", "returnedAt", "rows", "rowsAsked", "sent", "sheet", "shipped", "shippedPart", "toCirculate", "toHand", "updatedAt", "waiting"}
)

func jsonKeys(t *testing.T, raw []byte) []string {
	t.Helper()
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
	return slices.Sorted(maps.Keys(object))
}

// markingList — список файлов: ключи каждой строки — listKeys.
func markingList(t *testing.T, server *Server) []repository.MarkingFileSummary {
	t.Helper()
	response := markingGet(server, "/api/marking/files")
	if response.Code != http.StatusOK {
		t.Fatalf("список: %d %s", response.Code, response.Body.String())
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &raw); err != nil {
		t.Fatalf("список: %v %s", err, response.Body.String())
	}
	for _, item := range raw {
		if keys := jsonKeys(t, item); !slices.Equal(keys, listKeys) {
			t.Errorf("ключи строки списка %v", keys)
		}
	}
	var items []repository.MarkingFileSummary
	json.Unmarshal(response.Body.Bytes(), &items)
	return items
}

type fileResponse struct {
	ImporterActs bool     `json:"importerActs"`
	ID           int64    `json:"id"`
	FileName     string   `json:"fileName"`
	Sheets       []string `json:"sheets"`
	Sheet        string   `json:"sheet"`
	Fields       []struct {
		Key     string   `json:"key"`
		Options []string `json:"options"`
	} `json:"fields"`
	Rows []struct {
		SourceRow int                     `json:"sourceRow"`
		Cells     map[string]marking.Cell `json:"cells"`
	} `json:"rows"`
	AI *struct {
		Used  []string `json:"used"`
		Error *string  `json:"error"`
	} `json:"ai"`
	Check      *marking.CheckResponse `json:"check"`
	HasSource  bool                   `json:"hasSource"`
	CreatedBy  string                 `json:"createdByName"`
	Owner      *int64                 `json:"createdBy"`
	ReturnedAt *time.Time             `json:"returnedAt"`
	Sent       bool                   `json:"sent"`
	CreatedAt  time.Time              `json:"createdAt"`
	// Импортер заказа и «свободен» (клиенту — всегда пусто).
	ImporterID   *int64 `json:"importerId"`
	ImporterName string `json:"importerName"`
	Free         bool   `json:"free"`
	// RulesApplied — нажали «Заполнить по правилу».
	RulesApplied bool `json:"rulesApplied"`
}

// decodeFile — ответ «файл»: ключи — fileKeys; после «Заполнить по правилу» может быть ещё producers (клиенту
// rulesApplied всегда false — у него producers не допускается). rule — значения правила, только сотруднику: кому он
// приходит, проверяет TestMarkingFileRuleValues.
func decodeFile(t *testing.T, response *httptest.ResponseRecorder, code int) fileResponse {
	t.Helper()
	if response.Code != code {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	var file fileResponse
	if err := json.Unmarshal(response.Body.Bytes(), &file); err != nil {
		t.Fatal(err)
	}
	keys := slices.DeleteFunc(jsonKeys(t, response.Body.Bytes()), func(key string) bool { return key == "rule" })
	if file.RulesApplied {
		keys = slices.DeleteFunc(keys, func(key string) bool { return key == "producers" })
	}
	if !slices.Equal(keys, fileKeys) {
		t.Errorf("ключи файла %v", keys)
	}
	return file
}

func errorField(response *httptest.ResponseRecorder) string {
	var body struct {
		Error struct{ Field string } `json:"error"`
	}
	json.Unmarshal(response.Body.Bytes(), &body)
	return body.Error.Field
}

func volkova(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova.xlsx"))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// Загрузка: ошибки файла — 400 и ничего не создано; удачная — 201, файл в БД, исходник в R2, тот же файл по GET и
// в списке со счётчиками.
func TestCreateMarkingFile(t *testing.T) {
	data := volkova(t)
	for _, tc := range []struct {
		name, fileName, sheet string
		content               []byte
		wantField             string
	}{
		{"не Excel", "заказ.csv", "", data, "file"},
		{"без файла", "", "", nil, "file"},
		{"битый xlsx", "заказ.xlsx", "", []byte("не excel"), "file"},
		{"нет листа", "volkova.xlsx", "Нет такого", data, "sheet"},
	} {
		server, repo := markingServer(repository.RoleAdmin)
		response := serveMarking(server, true, multipartRequest(t, tc.fileName, tc.content, tc.sheet))
		if response.Code != http.StatusBadRequest || errorField(response) != tc.wantField || len(repo.files) != 0 {
			t.Errorf("%s: %d %s, файлов %d", tc.name, response.Code, response.Body.String(), len(repo.files))
		}
	}

	server, repo := markingServer(repository.RoleAdmin)
	created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "volkova.xlsx", data, "")), http.StatusCreated)
	if created.ID != 1 || created.FileName != "volkova.xlsx" || created.Sheet != "Обработка" || len(created.Sheets) != 3 ||
		len(created.Fields) != 23 || len(created.Rows) == 0 {
		t.Fatalf("ответ: id %d, файл %q, лист %q, листы %v, полей %d, строк %d", created.ID, created.FileName, created.Sheet,
			created.Sheets, len(created.Fields), len(created.Rows))
	}
	if created.Fields[0].Key != "brand" || len(created.Fields[0].Options) == 0 || created.Fields[1].Key != "article" || created.Fields[1].Options != nil {
		t.Errorf("поля: %+v", created.Fields[:2])
	}
	if created.AI == nil || created.AI.Used == nil || len(created.AI.Used) != 0 || created.AI.Error == nil || *created.AI.Error != "" {
		t.Errorf("ai: %+v", created.AI)
	}
	if created.Check != nil || !created.HasSource || created.CreatedBy != "Alina" || created.CreatedAt.IsZero() {
		t.Errorf("check %v, hasSource %v, загрузил %q %v", created.Check, created.HasSource, created.CreatedBy, created.CreatedAt)
	}
	ask, ready := 0, 0
	for _, row := range created.Rows {
		if len(row.Cells) != 23 || row.SourceRow < 2 {
			t.Fatalf("строка %d: %d ячеек", row.SourceRow, len(row.Cells))
		}
		asks := 0
		for key, cell := range row.Cells {
			if cell.Status == marking.StatusPending {
				t.Errorf("строка %d, %s: pending в ответе", row.SourceRow, key)
			}
			if cell.Status == marking.StatusAsk {
				asks++
			}
		}
		ask += asks
		if asks == 0 {
			ready++
		}
	}

	// Исходник — в R2 под marking/1-…, ровно тот же файл.
	objects, _ := repo.store.List(context.Background())
	if len(objects) != 1 || !strings.HasPrefix(objects[0].Key, "marking/1-") || repo.files[1].SourceKey != objects[0].Key {
		t.Fatalf("объекты R2 %+v, ключ в БД %q", objects, repo.files[1].SourceKey)
	}
	source, size, release, err := repo.store.MarkingSourceFile(context.Background(), objects[0].Key)
	if err != nil {
		t.Fatal(err)
	}
	stored, _ := io.ReadAll(io.NewSectionReader(source, 0, size))
	release()
	if !bytes.Equal(stored, data) {
		t.Error("в R2 не тот файл")
	}

	opened := decodeFile(t, markingGet(server, "/api/marking/files/1"), http.StatusOK)
	if opened.FileName != created.FileName || opened.Sheet != created.Sheet || len(opened.Rows) != len(created.Rows) || !opened.HasSource ||
		opened.AI == nil || len(opened.AI.Used) != 0 || opened.AI.Used == nil || *opened.AI.Error != "" {
		t.Errorf("открыт: %+v", opened)
	}
	if !strings.Contains(markingGet(server, "/api/marking/files/1").Body.String(), `"check":null,"sent":false,"returnedAt":null`) {
		t.Error("check и returnedAt — null, sent — false")
	}
	items := markingList(t, server)
	want := repository.MarkingFileSummary{ID: 1, Name: "volkova.xlsx", Sheet: "Обработка", Rows: len(created.Rows), Ready: ready, Ask: ask,
		Waiting: len(created.Rows) - ready, HasSource: true, CreatedByName: "Alina", ClientName: "Клиент заказа"}
	if len(items) != 1 || items[0].CreatedAt.IsZero() || items[0].CreatedBy == nil || *items[0].CreatedBy != 1 ||
		items[0].ClientID == nil || *items[0].ClientID != orderClient {
		t.Fatalf("список %+v", items)
	}
	items[0].CreatedAt, items[0].CreatedBy, items[0].ClientID = time.Time{}, nil, nil
	if items[0] != want {
		t.Errorf("список %+v, ждали %+v", items[0], want)
	}
	if ask == 0 {
		t.Error("в примере без ИИ ждали вопросы")
	}

	// Второй файл — сверху; пустой список — [].
	serveMarking(server, true, multipartRequest(t, "второй.xlsx", data, ""))
	if items := markingList(t, server); len(items) != 2 || items[0].ID != 2 || items[0].Name != "второй.xlsx" {
		t.Errorf("порядок списка %+v", items)
	}
	empty, _ := markingServer(repository.RoleAdmin)
	if response := markingGet(empty, "/api/marking/files"); response.Body.String() != "[]" {
		t.Errorf("пустой список: %s", response.Body.String())
	}
}

// uploadFor — загрузка как multipartRequest, но clientId — client (nil — поля нет).
func uploadFor(t *testing.T, content []byte, sheet string, client *string) *http.Request {
	importer := strconv.FormatInt(orderImporter, 10)
	return uploadWith(t, content, sheet, client, &importer)
}

// uploadWith — uploadFor с importerId — importer (nil — поля нет).
func uploadWith(t *testing.T, content []byte, sheet string, client, importer *string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "заказ.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	part.Write(content)
	if sheet != "" {
		writer.WriteField("sheet", sheet)
	}
	if client != nil {
		writer.WriteField("clientId", *client)
	}
	if importer != nil {
		writer.WriteField("importerId", *importer)
	}
	writer.Close()
	request := httptest.NewRequest(http.MethodPost, "/api/marking/files", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	return request
}

// Клиент заказа: всем, кроме клиента, — обязательный clientId действующего аккаунта «Клиент», проверка до разбора
// (битый файл не разбирается: ошибка — про клиента, а не про файл); у клиента — он сам, поле не смотрится.
func TestCreateMarkingFileClient(t *testing.T) {
	str := func(s string) *string { return &s }
	disabled := time.Now()
	setUsers := func(repo *markingRepository) {
		repo.users[1] = repository.User{ID: 1, Name: "Сам клиент", Role: repository.RoleClient}
		repo.users[5] = repository.User{ID: 5, Name: "Иван", Role: repository.RoleImporter}
		repo.users[6] = repository.User{ID: 6, Name: "Бывший", Role: repository.RoleClient, DisabledAt: &disabled}
	}
	for _, role := range []string{repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator, repository.RoleSupplier} {
		for _, client := range []*string{nil, str(""), str("abc"), str("0"), str("-3"), str("5"), str("6"), str("777")} {
			_, repo := markingServer(role)
			setUsers(repo)
			server := as(repo, 2, role)
			for _, sheet := range []string{"", "Sheet1"} {
				response := serveMarking(server, true, uploadFor(t, []byte("не excel"), sheet, client))
				if response.Code != http.StatusBadRequest || errorField(response) != "clientId" || !strings.Contains(response.Body.String(), "Выберите клиента") ||
					len(repo.files) != 0 {
					t.Errorf("%s, clientId %v, лист %q: %d %s, файлов %d", role, client, sheet, response.Code, response.Body.String(), len(repo.files))
				}
			}
		}
		_, repo := markingServer(role)
		setUsers(repo)
		created := decodeFile(t, serveMarking(as(repo, 2, role), true, uploadFor(t, twoSheetBook(t), "Sheet1", str("900"))), http.StatusCreated)
		var body struct {
			ClientID   *int64 `json:"clientId"`
			ClientName string `json:"clientName"`
		}
		opened := markingGet(as(repo, 2, role), "/api/marking/files/"+strconv.FormatInt(created.ID, 10))
		json.Unmarshal(opened.Body.Bytes(), &body)
		if stored := repo.files[created.ID].ClientID; stored == nil || *stored != orderClient || body.ClientID == nil || *body.ClientID != orderClient ||
			body.ClientName != "Клиент заказа" {
			t.Errorf("%s: клиент %v, ответ %+v", role, stored, body)
		}
	}
	// Клиент — сам себе клиент: без поля и с чужим id.
	for _, client := range []*string{nil, str("900")} {
		_, repo := markingServer(repository.RoleClient)
		setUsers(repo)
		response := serveMarking(as(repo, 1, repository.RoleClient), true, uploadFor(t, twoSheetBook(t), "Sheet1", client))
		created := decodeFile(t, response, http.StatusCreated)
		if stored := repo.files[created.ID].ClientID; stored == nil || *stored != 1 ||
			!strings.Contains(response.Body.String(), `"clientId":1,"clientName":"Сам клиент"`) {
			t.Errorf("клиент, clientId %v: в БД %v, ответ %s", client, stored, response.Body.String())
		}
		if items := markingList(t, as(repo, 1, repository.RoleClient)); len(items) != 1 || items[0].ClientName != "Сам клиент" {
			t.Errorf("клиент: список %+v", items)
		}
	}
}

// Список клиентов для выбора: действующие клиенты по имени (пустое — email), затем id; клиенту и карго — 403.
func TestMarkingClients(t *testing.T) {
	disabled := time.Now()
	for _, role := range []string{repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator, repository.RoleSupplier} {
		_, repo := markingServer(role)
		repo.users[901] = repository.User{ID: 901, Email: "a@client", Role: repository.RoleClient}
		repo.users[904] = repository.User{ID: 904, Name: "Аня", Role: repository.RoleClient}
		repo.users[902] = repository.User{ID: 902, Name: "Аня", Role: repository.RoleClient}
		repo.users[903] = repository.User{ID: 903, Name: "Блок", Role: repository.RoleClient, DisabledAt: &disabled}
		repo.users[5] = repository.User{ID: 5, Name: "Иван", Role: repository.RoleImporter}
		response := markingGet(as(repo, 2, role), "/api/marking/clients")
		want := `[{"id":901,"name":"a@client"},{"id":902,"name":"Аня"},{"id":904,"name":"Аня"},{"id":900,"name":"Клиент заказа"}]`
		if response.Code != http.StatusOK || response.Body.String() != want {
			t.Errorf("%s: %d %s", role, response.Code, response.Body.String())
		}
	}
	for _, role := range []string{repository.RoleClient, repository.RoleCargo} {
		server, _ := markingServer(role)
		if response := markingGet(server, "/api/marking/clients"); response.Code != http.StatusForbidden {
			t.Errorf("%s: %d %s", role, response.Code, response.Body.String())
		}
	}
}

// noLogin и ИИН/БИН клиентов — только импортёру, и ИИН/БИН — только из его собственных актов; администратору, модератору и
// поставщику — лишь id и имя.
func TestMarkingClientsImporterOnly(t *testing.T) {
	repo, id := importerOrder(t)
	repo.files[id].ClientID = new(shipClient)
	repo.users = map[int64]repository.User{shipClient: {ID: shipClient, Name: "Тест Клиент", Role: repository.RoleClient}, shipStranger: {ID: shipStranger, Name: "Другой Клиент", Role: repository.RoleClient},
		903: {ID: 903, Name: "Без входа", Email: "903@clients.invalid", Role: repository.RoleClient}}
	importer := as(repo, shipImporter, repository.RoleImporter)
	items := `[{"fileId":{file},"sourceRow":5,"count":1}]`
	decodeOperation(t, markingSend(importer, http.MethodPost, circulatePath, withDetails(operationBody(id, "", items))), http.StatusCreated)
	decodeOperation(t, markingSend(importer, http.MethodPost, handOverPath, withAct(repo, operationBody(id, "", items))), http.StatusCreated)
	repo.importerOperations = append(repo.importerOperations, repository.MarkingImporterOperation{ID: 3, ImporterID: shipImporter2, Kind: repository.MarkingOperationHandover,
		Details: repository.JSON(`{"sellerBin":"123456789012","buyers":[{"clientId":1,"bin":"111111111111"},{"clientId":9,"bin":"987654321001"}]}`)})

	const plain = `[{"id":903,"name":"Без входа"},{"id":9,"name":"Другой Клиент"},{"id":1,"name":"Тест Клиент"}]`
	for _, tc := range []struct {
		name string
		id   int64
		role string
		want string
	}{
		{"импортёр", shipImporter, repository.RoleImporter, `[{"id":903,"name":"Без входа","noLogin":true},{"id":9,"name":"Другой Клиент"},{"id":1,"name":"Тест Клиент","bin":"987654321098"}]`},
		{"другой импортёр", shipImporter2, repository.RoleImporter,
			`[{"id":903,"name":"Без входа","noLogin":true},{"id":9,"name":"Другой Клиент","bin":"987654321001"},{"id":1,"name":"Тест Клиент","bin":"111111111111"}]`},
		{"импортёр без актов", 77, repository.RoleImporter, `[{"id":903,"name":"Без входа","noLogin":true},{"id":9,"name":"Другой Клиент"},{"id":1,"name":"Тест Клиент"}]`},
		{"администратор", 5, repository.RoleAdmin, plain},
		{"модератор", 4, repository.RoleModerator, plain},
		{"поставщик", 13, repository.RoleSupplier, plain},
		// Роль, а не id: акты сотрудника, который был импортёром, администратору ИИН/БИН не открывают.
		{"администратор, бывший импортёр", shipImporter, repository.RoleAdmin, plain},
	} {
		if response := markingGet(as(repo, tc.id, tc.role), "/api/marking/clients"); response.Code != http.StatusOK || response.Body.String() != tc.want {
			t.Errorf("%s: %d %s, ждали %s", tc.name, response.Code, response.Body.String(), tc.want)
		}
	}
}

// Клиент созданного заказа: ставит сотрудник, который правит заказ; не клиент, заблокирован или не указан — 400; открытый
// клиенту заказ и заказ самого клиента — 409; клиенту и поставщику — 403, чужой заказ — 404 или 403.
func TestSetMarkingClient(t *testing.T) {
	repo, o := assigneeSetup(t)
	disabled := time.Now()
	repo.users[904] = repository.User{ID: 904, Name: "L044", Role: repository.RoleClient}
	repo.users[905] = repository.User{ID: 905, Name: "L577", Role: repository.RoleClient}
	repo.users[903] = repository.User{ID: 903, Name: "Блок", Role: repository.RoleClient, DisabledAt: &disabled}
	put := func(user int64, role string, file int64, body string) int {
		t.Helper()
		response := markingSend(as(repo, user, role), http.MethodPut, markingPath(file)+"/client", body)
		if markingDone(response) {
			return http.StatusNoContent
		}
		return response.Code
	}
	repo.files[o.own].ClientID, repo.files[o.moder].ClientID, repo.files[o.draft].ClientID = nil, nil, new(int64(1))
	for _, step := range []struct {
		name string
		user int64
		role string
		file int64
		body string
		code int
	}{
		{"клиента нет в теле", 2, repository.RoleImporter, o.own, "{}", http.StatusBadRequest},
		{"не число", 2, repository.RoleImporter, o.own, `{"clientId":"x"}`, http.StatusBadRequest},
		{"не клиент", 2, repository.RoleImporter, o.own, `{"clientId":3}`, http.StatusBadRequest},
		{"заблокирован", 2, repository.RoleImporter, o.own, `{"clientId":903}`, http.StatusBadRequest},
		{"свой заказ импортера", 2, repository.RoleImporter, o.own, `{"clientId":904}`, http.StatusNoContent},
		{"сменить", 2, repository.RoleImporter, o.own, `{"clientId":905}`, http.StatusNoContent},
		{"заказ другого импортера", 2, repository.RoleImporter, o.other, `{"clientId":904}`, http.StatusForbidden},
		{"свой заказ модератора", 4, repository.RoleModerator, o.moder, `{"clientId":904}`, http.StatusNoContent},
		{"чужой заказ модератору", 4, repository.RoleModerator, o.own, `{"clientId":904}`, http.StatusNotFound},
		{"заказ самого клиента", 7, repository.RoleAdmin, o.draft, `{"clientId":904}`, http.StatusConflict},
		{"клиенту", 1, repository.RoleClient, o.draft, `{"clientId":904}`, http.StatusForbidden},
		{"логисту", 1, repository.RoleCargo, o.own, `{"clientId":904}`, http.StatusForbidden},
		{"нет заказа", 7, repository.RoleAdmin, 999, `{"clientId":904}`, http.StatusNotFound},
	} {
		if code := put(step.user, step.role, step.file, step.body); code != step.code {
			t.Errorf("%s: %d, ждали %d", step.name, code, step.code)
		}
	}
	if got := repo.files[o.own].ClientID; got == nil || *got != 905 {
		t.Errorf("клиент заказа %v, ждали 905", got)
	}
	repo.files[o.own].MarksOpenedAt = &disabled
	if code := put(2, repository.RoleImporter, o.own, `{"clientId":904}`); code != http.StatusConflict {
		t.Errorf("маркировки открыты: %d", code)
	}
	supplier := repository.User{ID: 6, Role: repository.RoleSupplier}
	repo.users[6] = supplier
	repo.files[o.moder].CreatedBy = &supplier.ID
	if code := put(6, repository.RoleSupplier, o.moder, `{"clientId":905}`); code != http.StatusForbidden {
		t.Errorf("поставщику: %d", code)
	}
}

// Выключенное хранилище (нет R2_*) или сбой R2 — файл создан без исходника, остальное работает; смена листа — 400.
func TestMarkingFileWithoutSource(t *testing.T) {
	disabled, err := photostore.New(photostore.Config{})
	if err != nil {
		t.Fatal(err)
	}
	for name, store := range map[string]*photostore.Store{"выключено": disabled, "сбой R2": photostore.NewFailing(errors.New("R2 недоступен"))} {
		server, repo := markingServer(repository.RoleAdmin)
		repo.store = store
		useSlots(server, repo, &markingSlot{name: "first"}, &markingSlot{name: "second"})
		created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "volkova.xlsx", volkova(t), "")), http.StatusCreated)
		if created.HasSource || repo.files[created.ID].SourceKey != "" {
			t.Errorf("%s: hasSource %v, ключ %q", name, created.HasSource, repo.files[created.ID].SourceKey)
		}
		if items := markingList(t, server); len(items) != 1 || items[0].HasSource {
			t.Errorf("%s: список %+v", name, items)
		}
		response := markingSend(server, http.MethodPost, "/api/marking/files/1/sheet", `{"sheet":"Лист_1"}`)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Исходный файл не сохранён: загрузите его заново") {
			t.Errorf("%s: смена листа %d %s", name, response.Code, response.Body.String())
		}
		rows, _ := json.Marshal(created.Rows)
		if response := markingSend(server, http.MethodPut, "/api/marking/files/1", `{"sheet":"Обработка","rows":`+string(rows)+`}`); response.Code != http.StatusOK {
			t.Errorf("%s: сохранение %d %s", name, response.Code, response.Body.String())
		}
		if response := serveHandler(http.MethodDelete, "/files/:id", "/files/1", "", server.deleteMarkingFile); response.Code != http.StatusNoContent || len(repo.files) != 0 {
			t.Errorf("%s: удаление %d %s", name, response.Code, response.Body.String())
		}
	}
}

// Две строки: в первой два вопроса (у одного — причина), вторая готова.
const twoRowsJSON = `[{"sourceRow":2,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},` +
	`"upper":{"source":"кожа","value":"","status":"ask","options":["Кожа","Натуральная кожа"],"note":"какая кожа"},` +
	`"lining":{"source":"Экокожа","value":"","status":"ask","reason":"boxes"}}},` +
	`{"sourceRow":3,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"fixed","by":"человек"},"heel":{"source":"","value":"мой текст","status":"ok"}}}]`

// fullRows — строки JSON, где недостающие из 22 полей — пустые ячейки ok (PUT принимает только строки со всеми полями).
func fullRows(t *testing.T, raw string) string {
	t.Helper()
	var rows []marking.Row
	if err := json.Unmarshal([]byte(raw), &rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		for _, field := range marking.Fields() {
			if _, ok := row.Cells[field.Key]; !ok {
				row.Cells[field.Key] = marking.Cell{Status: marking.StatusOK}
			}
		}
	}
	out, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// Сохранение таблицы: счётчики пересчитывает сервер; таблица возвращается как сохранили; неверный вход — 400 и
// ничего не записано; remarks нет — замечания не трогаются, есть — заменяются.
func TestSaveMarkingFile(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", "[]", "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	two := fullRows(t, twoRowsJSON)
	if response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+two+`}`); response.Code != http.StatusOK {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	items := markingList(t, server)
	if items[0].Rows != 2 || items[0].Ready != 1 || items[0].Ask != 2 || items[0].Remarks != 0 || items[0].Checked {
		t.Errorf("счётчики %+v", items[0])
	}
	opened := decodeFile(t, markingGet(server, path), http.StatusOK)
	if len(opened.Rows) != 2 || opened.Rows[0].Cells["upper"].Note != "какая кожа" || opened.Rows[1].Cells["brand"].By != marking.ByHuman ||
		opened.Rows[1].Cells["heel"].Value != "мой текст" || opened.Rows[0].Cells["lining"].Reason != marking.ReasonBoxes ||
		opened.Rows[0].Cells["upper"].Reason != "" {
		t.Errorf("таблица %+v", opened.Rows)
	}

	before := *repo.files[id]
	row := func(sourceRow int, cells string) string {
		return `{"sheet":"Sheet1","rows":` + fullRows(t, `[{"sourceRow":`+strconv.Itoa(sourceRow)+`,"cells":{`+cells+`}}]`) + `}`
	}
	without := fullRows(t, `[{"sourceRow":7,"cells":{}}]`)
	without = strings.Replace(without, `"color":{"source":"","value":"","status":"ok"},`, "", 1)
	tooMany := `{"sheet":"Sheet1","rows":[` + strings.TrimSuffix(strings.Repeat(`{"cells":{}},`, marking.MaxRows+1), ",") + `]}`
	for _, tc := range []struct{ name, body, field, message string }{
		{"неверный статус", row(2, `"brand":{"value":"X","status":"pending"}`), "rows", "Неизвестный статус ячейки «pending»"},
		{"пустой статус", row(2, `"brand":{"value":"X"}`), "rows", "Неизвестный статус ячейки «»"},
		{"неизвестное поле", row(2, `"price":{"value":"1","status":"ok"}`), "rows", "Неизвестное поле «price»"},
		{"не все поля", `{"sheet":"Sheet1","rows":` + without + `}`, "rows", "Строка 7: нет поля «Цвет»"},
		{"sourceRow 0", row(0, ""), "rows", "Номер строки файла должен быть больше нуля"},
		{"без sourceRow", `{"sheet":"Sheet1","rows":` + strings.Replace(fullRows(t, `[{"sourceRow":1,"cells":{}}]`), `"sourceRow":1,`, "", 1) + `}`, "rows", "больше нуля"},
		{"дубль sourceRow", `{"sheet":"Sheet1","rows":` + fullRows(t, `[{"sourceRow":4,"cells":{}},{"sourceRow":4,"cells":{}}]`) + `}`, "rows", "Строка 4 повторяется"},
		{"больше 5000 строк", tooMany, "rows", "больше 5000"},
		{"не JSON", `таблица`, "rows", ""},
		{"поле замечания чужое", `{"sheet":"Sheet1","rows":` + two + `,"remarks":[{"rows":[2],"field":"price","text":"?"}]}`, "remarks", "price"},
		{"rows не массив", `{"sheet":"Sheet1","rows":{"sourceRow":1}}`, "rows", ""},
		{"без sheet", `{"rows":` + two + `}`, "sheet", "Не указан лист таблицы"},
		{"sheet null", `{"sheet":null,"rows":` + two + `}`, "sheet", "Не указан лист таблицы"},
		{"без rows", `{"sheet":"Sheet1","remarks":[]}`, "rows", "Нет строк таблицы"},
		{"rows null", `{"sheet":"Sheet1","rows":null,"remarks":[]}`, "rows", "Нет строк таблицы"},
		{"пустая таблица поверх непустой", `{"sheet":"Sheet1","rows":[],"remarks":[]}`, "rows", "Пустая таблица не сохраняется"},
	} {
		response := markingSend(server, http.MethodPut, path, tc.body)
		if response.Code != http.StatusBadRequest || errorField(response) != tc.field || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		if !reflectEqualFile(before, *repo.files[id]) {
			t.Fatalf("%s: записано при ошибке", tc.name)
		}
	}

	// Таблица другого листа (лист файла сменили, страница устарела) — 409, ничего не записано.
	response := markingSend(server, http.MethodPut, path, `{"sheet":"Второй","rows":`+fullRows(t, checkRowsJSON)+`,"remarks":[]}`)
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Таблица относится к другому листу: обновите страницу") {
		t.Errorf("чужой лист: %d %s", response.Code, response.Body.String())
	}
	if !reflectEqualFile(before, *repo.files[id]) {
		t.Fatal("чужой лист: записано")
	}

	// Замечания: есть — заменяются (и их число), нет — остаются (строка 2 из замечаний в таблице осталась).
	remark := `{"rows":[2],"field":"upper","text":"Верх под вопросом","suggestion":"Кожа","byPhoto":false}`
	markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+two+`,"remarks":[`+remark+`,`+remark+`]}`)
	if items := markingList(t, server); items[0].Remarks != 2 {
		t.Errorf("замечаний %d", items[0].Remarks)
	}
	one := fullRows(t, `[{"sourceRow":2,"cells":{"brand":{"source":"X","value":"X","status":"ok"}}}]`)
	markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+one+`}`)
	if items := markingList(t, server); items[0].Remarks != 2 || items[0].Rows != 1 || items[0].Ready != 1 || items[0].Ask != 0 {
		t.Errorf("без remarks: %+v", items[0])
	}
	markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+one+`,"remarks":[]}`)
	if items := markingList(t, server); items[0].Remarks != 0 || string(repo.files[id].Remarks) != "[]" {
		t.Errorf("remarks []: %+v %s", items[0], repo.files[id].Remarks)
	}

	// Пустая таблица поверх пустой — можно.
	empty := addFile(t, repo, "пустой.xlsx", "[]", "")
	if response := markingSend(server, http.MethodPut, "/api/marking/files/"+strconv.FormatInt(empty, 10), `{"sheet":"Sheet1","rows":[]}`); response.Code != http.StatusOK || response.Body.String() != `{"rows":[],"stale":false}` {
		t.Errorf("пустая поверх пустой: %d %s", response.Code, response.Body.String())
	}
}

// Большая таблица (3000 строк, все 15 полей сайта) укладывается в лимит тела PUT.
func TestSaveMarkingFileLargeTable(t *testing.T) {
	cells := `"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},"article":{"source":"S1","value":"S1","status":"ok"},` +
		`"color":{"source":"Черный","value":"Черный","status":"ok"},"kind":{"source":"Кроссовки летние женские","value":"Кроссовки","status":"fixed"},` +
		`"child":{"source":"Ж","value":"Нет","status":"fixed"},"gender":{"source":"Ж","value":"Женский","status":"fixed"},` +
		`"usage":{"source":"Кроссовки летние женские","value":"Летняя обувь","status":"fixed"},"upper":{"source":"Текстиль","value":"Текстиль","status":"ok"},` +
		`"lining":{"source":"Экокожа","value":"Искусственная кожа","status":"ai"},"sole":{"source":"ПУ","value":"Полиуретан","status":"fixed"},` +
		`"heel":{"source":"","value":"","status":"ok"},"sizes":{"source":"36-40 (12221)","value":"36-2, 37-4","status":"ok"},` +
		`"boxes":{"source":"1","value":"1","status":"ok"},"pairsPerBox":{"source":"6","value":"6","status":"ok"},"totalPairs":{"source":"6","value":"6","status":"ok"}`
	rows := make([]string, 3000)
	for i := range rows {
		rows[i] = `{"sourceRow":` + strconv.Itoa(i+2) + `,"cells":{` + cells + `}}`
	}
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", "[]", "")
	response := markingSend(server, http.MethodPut, "/api/marking/files/"+strconv.FormatInt(id, 10), `{"sheet":"Sheet1","rows":[`+strings.Join(rows, ",")+`]}`)
	if response.Code != http.StatusOK || repo.files[id].RowCount != 3000 || repo.files[id].ReadyCount != 3000 {
		t.Errorf("%d %s, строк %d", response.Code, response.Body.String(), repo.files[id].RowCount)
	}
}

// ruleCellsMatch — ячейки строки совпадают с want по значению, статусу и автору.
func ruleCellsMatch(t *testing.T, where string, cells map[string]marking.Cell, want map[string]marking.Cell) {
	t.Helper()
	for key, cell := range want {
		if got := cells[key]; got.Value != cell.Value || got.Status != cell.Status || got.By != cell.By {
			t.Errorf("%s, %s: %+v, ожидалось %+v", where, key, got, cell)
		}
	}
}

// leatherBootsRow — строка с полями сайта для правила маркировок: кожаные ботинки, sizes, gender; extra — свои ячейки.
func leatherBootsRow(t *testing.T, gender, sizes, extra string) string {
	t.Helper()
	// Итого — 2 пары: так у всех размерных рядов, с которыми её вызывают.
	return fullRows(t, `[{"sourceRow":2,"cells":{"upper":{"value":"Кожа","status":"ok"},"kind":{"value":"Ботинки","status":"ok"},`+
		`"gender":{"value":"`+gender+`","status":"ok"},"child":{"value":"Нет","status":"ok"},"sizes":{"value":"`+sizes+`","status":"ok"},`+
		`"usage":{"value":"Повседневная обувь","status":"ok"},"totalPairs":{"value":"2","status":"ok"},`+siteCellsJSON+extra+`}}]`)
}

// siteCellsJSON — заполненные поля сайта для строк тестов: проверка программой по ним замечаний не даёт.
const siteCellsJSON = `"brand":{"value":"BONAVI","status":"ok"},"article":{"value":"A1","status":"ok"},"color":{"value":"Черный","status":"ok"},` +
	`"lining":{"value":"Текстиль","status":"ok"},"sole":{"value":"Резина","status":"ok"}`

// PUT файла пересчитывает ячейки правила и возвращает строки; непустая правка человека остаётся. Старый файл без
// ячеек правила получает их при открытии без записи в БД.
func TestSaveMarkingFileAppliesRules(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", "[]", "")
	rulesApplied(repo, id)
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	rows := leatherBootsRow(t, "Женский", "36-1, 38-1",
		`,"kpved":{"value":"мой код","status":"ok","by":"человек"},"tnved":{"value":"старое","status":"ok","by":"правило"}`)
	response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+rows+`}`)
	var saved struct {
		Rows []marking.Row `json:"rows"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &saved) != nil || len(saved.Rows) != 1 {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	want := map[string]marking.Cell{
		"kpved":    {Value: "мой код", Status: marking.StatusOK, By: marking.ByHuman},
		"tnved":    {Value: "36: 6403911100; 38: 6403911800", Status: marking.StatusOK, By: marking.ByRule},
		"gpc":      {Value: "10001076", Status: marking.StatusOK, By: marking.ByRule},
		"document": {Value: "Декларация ЕАЭС № BY/112 11.01. ТР017 122.01 32853, 10.07.2026 – 13.07.2028", Status: marking.StatusOK, By: marking.ByRule},
		"producer": {Value: "温州市鹿城区嘉昇电子商务商行|Wenzhou Lucheng District Jiasheng E-commerce Firm", Status: marking.StatusOK, By: marking.ByRule},
	}
	ruleCellsMatch(t, "ответ PUT", saved.Rows[0].Cells, want)
	var stored []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &stored); err != nil || len(stored) != 1 {
		t.Fatalf("в БД: %v %s", err, repo.files[id].TableRows)
	}
	ruleCellsMatch(t, "в БД", stored[0].Cells, want)

	old := addFile(t, repo, "старый.xlsx", checkRowsJSON, "")
	before := *repo.files[old]
	opened := decodeFile(t, markingGet(server, "/api/marking/files/"+strconv.FormatInt(old, 10)), http.StatusOK)
	for _, row := range opened.Rows {
		if _, ok := row.Cells["tnved"]; !ok {
			t.Errorf("строка %d без ячеек правила: %+v", row.SourceRow, row.Cells)
		}
	}
	if !reflectEqualFile(before, *repo.files[old]) {
		t.Error("открытие записало файл")
	}
}

// Правило маркировок: по умолчанию — встроенное; сохранённое администратором действует на файлы при открытии;
// неверное — 400, ничего не сохранено.
func TestMarkingRules(t *testing.T) {
	for _, role := range []string{repository.RoleAdmin, repository.RoleImporter} {
		t.Run(role, func(t *testing.T) { testMarkingRules(t, role) })
	}
}

func testMarkingRules(t *testing.T, role string) {
	server, repo := markingServer(role)
	response := markingGet(server, "/api/marking/rules")
	var rules marking.Rules
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &rules) != nil || len(rules.Groups) != 7 ||
		rules.Adult.Producer.TaxID != "923303027519" || !strings.Contains(response.Body.String(), `"taxId":"923303027519"`) {
		t.Fatalf("GET: %d %s", response.Code, response.Body.String())
	}
	if keys := jsonKeys(t, response.Body.Bytes()); !slices.Equal(keys, []string{"adult", "child", "groups"}) {
		t.Errorf("ключи правила %v", keys)
	}

	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Мужской", "40-1, 41-1", ""), "")
	rulesApplied(repo, id)
	rules.Groups[0].Men = " 6403911700 "
	body, _ := json.Marshal(rules)
	response = markingSend(server, http.MethodPut, "/api/marking/rules", string(body))
	var saved marking.Rules
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &saved) != nil || saved.Groups[0].Men != "6403911700" ||
		!strings.Contains(repo.settings["marking.rules"], `"men":"6403911700"`) {
		t.Fatalf("PUT: %d %s", response.Code, response.Body.String())
	}
	if again := markingGet(server, "/api/marking/rules"); !strings.Contains(again.Body.String(), `"men":"6403911700"`) {
		t.Errorf("GET после PUT: %s", again.Body.String())
	}
	opened := decodeFile(t, markingGet(server, "/api/marking/files/"+strconv.FormatInt(id, 10)), http.StatusOK)
	ruleCellsMatch(t, "файл после правки правила", opened.Rows[0].Cells, map[string]marking.Cell{
		"tnved": {Value: "40–41: 6403911700", Status: marking.StatusOK, By: marking.ByRule}})

	stored := repo.settings["marking.rules"]
	bad := saved
	bad.Groups = slices.Clone(saved.Groups)
	bad.Groups[0].Upper = []string{"Картон"}
	badBody, _ := json.Marshal(bad)
	for _, tc := range []struct{ name, body, message string }{
		{"неизвестный материал", string(badBody), "Строка 1 правила: материала верха «Картон» нет в списке сайта"},
		{"не JSON", "правило", "Не удалось прочитать правило"},
	} {
		response := markingSend(server, http.MethodPut, "/api/marking/rules", tc.body)
		if response.Code != http.StatusBadRequest || errorField(response) != "rules" || !strings.Contains(response.Body.String(), tc.message) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
		if repo.settings["marking.rules"] != stored {
			t.Errorf("%s: правило изменено", tc.name)
		}
	}
}

// Несуществующий файл — 404 на всех маршрутах с id; неверный id — 400. Просьбы администратору закрыты ролью (403), а фото без
// файла — 400: их проверяет клиент, у него доступ к заказу — раньше.
func TestMarkingFileNotFound(t *testing.T) {
	admin, _ := markingServer(repository.RoleAdmin)
	client, _ := markingServer(repository.RoleClient)
	for _, route := range markingRoutes {
		if !strings.Contains(route.path, "/files/1") {
			continue
		}
		target, server := strings.Replace(route.path, "/files/1", "/files/99", 1), admin
		if strings.HasSuffix(route.path, "-request") || strings.HasSuffix(route.path, "/photo") {
			server = client
		}
		response := markingSend(server, route.method, target, route.body)
		if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Файл не найден") {
			t.Errorf("%s %s: %d %s", route.method, target, response.Code, response.Body.String())
		}
	}
	if response := markingGet(admin, "/api/marking/files/abc"); response.Code != http.StatusBadRequest {
		t.Errorf("неверный id: %d", response.Code)
	}
}

// expectHidden — файл id чужой для server: в списке его нет (список пуст), маршруты с его id отвечают 404 «Файл не
// найден», данные не меняются.
func expectHidden(t *testing.T, who string, server *Server, repo *markingRepository, id int64) {
	t.Helper()
	before := *repo.files[id]
	if response := markingGet(server, "/api/marking/files"); response.Code != http.StatusOK || response.Body.String() != "[]" {
		t.Errorf("%s: список %d %s", who, response.Code, response.Body.String())
	}
	for _, route := range markingRoutes {
		if !strings.Contains(route.path, "/files/1") {
			continue
		}
		target := strings.Replace(route.path, "/files/1", "/files/"+strconv.FormatInt(id, 10), 1)
		response := markingSend(server, route.method, target, route.body)
		if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Файл не найден") {
			t.Errorf("%s %s %s: %d %s", who, route.method, target, response.Code, response.Body.String())
		}
	}
	if len(repo.files) != 1 || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("%s: изменён файл, файлов %d", who, len(repo.files))
	}
}

// Неотправленный незакреплённый файл модератора 1 не виден в списке импортера, другого модератора и клиента, а
// маршруты с его id отвечают 404 «Файл не найден» как несуществующему, данные не меняются. Владелец и администратор
// работают с файлом. Файл без загрузившего (created_by NULL) — импортеру 404, администратору виден.
func TestMarkingFilesOwnOnly(t *testing.T) {
	_, repo := markingServer(repository.RoleModerator)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "") // загрузил сотрудник 1
	repo.users[1] = repository.User{ID: 1, Role: repository.RoleModerator}
	expectHidden(t, "импортер", as(repo, 2, repository.RoleImporter), repo, id)
	expectHidden(t, "модератор", as(repo, 3, repository.RoleModerator), repo, id)
	expectHidden(t, "клиент", as(repo, 4, repository.RoleClient), repo, id)
	expectVisible := func(t *testing.T, who string, server *Server) {
		t.Helper()
		if opened := decodeFile(t, markingGet(server, "/api/marking/files/"+strconv.FormatInt(id, 10)), http.StatusOK); opened.ID != id || opened.FileName != "заказ.xlsx" {
			t.Errorf("%s: %+v", who, opened)
		}
		if items := markingList(t, server); len(items) != 1 || items[0].ID != id {
			t.Errorf("%s, список %+v", who, items)
		}
	}
	expectVisible(t, "владелец", as(repo, 1, repository.RoleModerator))
	expectVisible(t, "администратор", as(repo, 2, repository.RoleAdmin))

	repo.files[id].CreatedBy = nil
	expectHidden(t, "без загрузившего, сотрудник 1", as(repo, 1, repository.RoleImporter), repo, id)
	expectVisible(t, "без загрузившего, администратор", as(repo, 2, repository.RoleAdmin))
}

// twoSheetBook — xlsx с листами Sheet1 (одна строка заказа) и «Второй» (две строки).
func twoSheetBook(t *testing.T) []byte {
	t.Helper()
	header := []any{"Артикул", "Марка", "Наименование", "Пол", "Цвет", "Материал верха", "Материал подкладки", "Материал подошвы", "Размер", "Общее кол-во пар"}
	book := excelize.NewFile()
	defer book.Close()
	if _, err := book.NewSheet("Второй"); err != nil {
		t.Fatal(err)
	}
	sheets := map[string][][]any{
		"Sheet1": {header, {"S1", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8}},
		"Второй": {header, {"S2", "BONAVI", "Кроссовки летние женские", "Ж", "Черный", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8},
			{"S3", "BONAVI", "Кроссовки летние женские", "Ж", "Белый", "Текстиль", "Текстиль", "Резина", "36-40 (12221)", 8}},
	}
	for sheet, rows := range sheets {
		for r, row := range rows {
			cell, _ := excelize.CoordinatesToCellName(1, r+1)
			if err := book.SetSheetRow(sheet, cell, &row); err != nil {
				t.Fatal(err)
			}
		}
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// Смена листа: исходник из R2 разбирается заново по другому листу; проверка сбрасывается.
// noTempLeft — os.TempDir теста — пустая папка; в конце теста в ней не должно остаться временных файлов (исходник,
// скачанный для разбора или проверки, удаляется и при ошибке разбора).
func noTempLeft(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, dir)
	}
	t.Cleanup(func() {
		if left, _ := os.ReadDir(dir); len(left) != 0 {
			t.Errorf("временные файлы не удалены: %v", left)
		}
	})
}

func TestChangeMarkingSheet(t *testing.T) {
	noTempLeft(t)
	server, repo := markingServer(repository.RoleAdmin)
	created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "Sheet1")), http.StatusCreated)
	if created.Sheet != "Sheet1" || len(created.Rows) != 1 || !slices.Equal(created.Sheets, []string{"Sheet1", "Второй"}) {
		t.Fatalf("создан: лист %q, строк %d, листы %v", created.Sheet, len(created.Rows), created.Sheets)
	}
	now := time.Now()
	file := repo.files[created.ID]
	file.CheckedAt, file.RemarkCount, file.Remarks = &now, 1, repository.JSON(`[{"rows":[2],"field":"usage","text":"?","byPhoto":false}]`)

	path := "/api/marking/files/" + strconv.FormatInt(created.ID, 10) + "/sheet"
	for body, field := range map[string]string{`{"sheet":""}`: "sheet", `{"sheet":"Нет такого"}`: "sheet", `лист`: "sheet"} {
		if response := markingSend(server, http.MethodPost, path, body); response.Code != http.StatusBadRequest || errorField(response) != field {
			t.Errorf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	changed := decodeFile(t, markingSend(server, http.MethodPost, path, `{"sheet":"Второй"}`), http.StatusOK)
	if changed.Sheet != "Второй" || len(changed.Rows) != 2 || changed.Rows[1].Cells["article"].Value != "S3" || changed.Check != nil ||
		!changed.HasSource || changed.AI == nil || changed.AI.Used == nil {
		t.Errorf("после смены: лист %q, строк %d, check %v", changed.Sheet, len(changed.Rows), changed.Check)
	}
	items := markingList(t, server)
	if items[0].Sheet != "Второй" || items[0].Rows != 2 || items[0].Checked || items[0].Remarks != 0 {
		t.Errorf("список после смены %+v", items[0])
	}
}

// Две строки с одинаковым сочетанием (босоножки, зимняя обувь) — одно сочетание, замечание к обеим строкам.
// checkRowsJSON — две строки с одним сочетанием (артикулы A5 и A6); поля сайта заполнены так, что проверка программой
// замечаний не даёт (замечания в тестах — от сценарной модели).
const checkRowsJSON = `[{"sourceRow":5,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},
"kind":{"source":"Босоножки женские","value":"Босоножки","status":"fixed"},"usage":{"source":"Босоножки женские","value":"Повседневная обувь","status":"fixed"},
"sizes":{"source":"","value":"36-2, 37-4","status":"ok"},"totalPairs":{"value":"6","status":"ok"},"article":{"value":"A5","status":"ok"},` + checkSiteJSON + `}},
{"sourceRow":6,"cells":{"brand":{"source":"BONAVI","value":"BONAVI","status":"ok"},
"kind":{"source":"Босоножки женские","value":"Босоножки","status":"fixed"},"usage":{"source":"Босоножки женские","value":"Повседневная обувь","status":"fixed"},
"sizes":{"source":"","value":"37-1, 36-3","status":"ok"},"totalPairs":{"value":"4","status":"ok"},"article":{"value":"A6","status":"ok"},` + checkSiteJSON + `}}]`

// checkSiteJSON — поля сайта без артикула: он у каждой строки свой (один артикул в двух строках — замечание программы).
const checkSiteJSON = `"color":{"value":"Черный","status":"ok"},"child":{"value":"Нет","status":"ok"},` +
	`"gender":{"value":"Женский","status":"ok"},"upper":{"value":"Текстиль","status":"ok"},"lining":{"value":"Текстиль","status":"ok"},` +
	`"sole":{"value":"Резина","status":"ok"}`

// checkSlot — настроенная сценарная модель проверки: на любой запрос отвечает reply (настоящий ИИ не вызывается);
// beforeReply (если задан) выполняется перед ответом — «пока ИИ думал».
type checkSlot struct {
	markingSlot
	reply       string
	users       []string
	beforeReply func()
}

func (m *checkSlot) Configured() bool { return true }
func (m *checkSlot) AskJSON(_ context.Context, _, user string) (string, error) {
	m.calls++
	m.users = append(m.users, user)
	if m.beforeReply != nil {
		m.beforeReply()
	}
	return m.reply, nil
}

// checkServer — сервер администратора, первый слот маркировок — checkSlot.
func checkServer(reply string) (*Server, *markingRepository, *checkSlot) {
	server, repo := markingServer(repository.RoleAdmin)
	slot := &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: reply}
	useSlots(server, repo, slot, &markingSlot{name: "second"})
	return server, repo, slot
}

// Проверка — по сохранённой таблице; замечания, число проверенных и итог ИИ сохраняются и приходят в «файле».
func TestCheckMarkingFile(t *testing.T) {
	noTempLeft(t)
	const reply = `{"items":[{"id":1,"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"летняя обувь"}]}`
	const want = `{"remarks":[{"rows":[5,6],"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"Летняя обувь","byPhoto":false}],` +
		`"checked":1,"ai":{"used":["checker"],"error":""},"stale":false}`
	server, repo, slot := checkServer(reply)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	response := markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
	if slot.calls != 1 || strings.Contains(slot.users[0], "BONAVI") {
		t.Errorf("запросов %d: %v", slot.calls, slot.users)
	}
	if body := markingGet(server, "/api/marking/files/1").Body.String(); !strings.Contains(body, `"check":`+want+`,`) {
		t.Errorf("check в файле: %s", body[strings.Index(body, `"check"`):])
	}
	if items := markingList(t, server); !items[0].Checked || items[0].Remarks != 1 {
		t.Errorf("список %+v", items[0])
	}
	// Разобрали замечание — PUT с remarks: [] — проверка остаётся, замечаний нет.
	markingSend(server, http.MethodPut, "/api/marking/files/1", `{"sheet":"Sheet1","rows":`+fullRows(t, checkRowsJSON)+`,"remarks":[]}`)
	opened := decodeFile(t, markingGet(server, "/api/marking/files/1"), http.StatusOK)
	if opened.Check == nil || opened.Check.Remarks == nil || len(opened.Check.Remarks) != 0 || opened.Check.Checked != 1 {
		t.Errorf("после разбора: %+v", opened.Check)
	}
	if string(repo.files[id].Remarks) != "[]" {
		t.Errorf("замечания в БД %s", repo.files[id].Remarks)
	}

	// Замечаний нет — remarks: []; битый сохранённый исходник проверку не ломает (без фото).
	server, repo, slot = checkServer(`{"items":[]}`)
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", strings.NewReader("не excel"), int64(len("не excel")))
	addFile(t, repo, "заказ.xlsx", checkRowsJSON, key)
	response = markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if want := `{"remarks":[],"checked":1,"ai":{"used":["checker"],"error":""},"stale":false}`; response.Code != http.StatusOK || response.Body.String() != want || slot.calls != 1 {
		t.Errorf("без замечаний: %d %s", response.Code, response.Body.String())
	}
	if items := markingList(t, server); !items[0].Checked || items[0].Remarks != 0 {
		t.Errorf("список %+v", items[0])
	}

	// Модели не настроены — проверка только программой, итог записан; в списке сотрудника — «ИИ не проверял».
	plain, repo := markingServer(repository.RoleAdmin)
	addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	response = markingSend(plain, http.MethodPost, "/api/marking/files/1/check", "")
	if want := `{"remarks":[],"checked":0,"ai":{"used":[],"error":"ИИ выключен","skipped":1},"stale":false}`; response.Code != http.StatusOK ||
		response.Body.String() != want || repo.files[1].CheckedAt == nil {
		t.Errorf("без ИИ: %d %s", response.Code, response.Body.String())
	}
	if items := markingList(t, plain); !items[0].Checked || !items[0].AISkipped {
		t.Errorf("список без ИИ: %+v", items[0])
	}
}

// Лист сменили, пока ИИ проверял: замечания по строкам прежнего листа не сохраняются — 409, проверки в записи нет.
func TestCheckMarkingFileSheetChanged(t *testing.T) {
	server, repo, slot := checkServer(`{"items":[{"id":1,"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"летняя обувь"}]}`)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	slot.beforeReply = func() {
		// То же, что делает POST …/sheet: таблица другого листа, проверка сброшена.
		changed := repository.MarkingFile{ID: id, Sheets: repository.JSON(`["Sheet1","Второй"]`), Sheet: "Второй", TableRows: repository.JSON("[]")}
		if err := repo.ReplaceMarkingSheet(context.Background(), &changed); err != nil {
			t.Error(err)
		}
	}
	response := markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Лист сменили, пока шла проверка: запустите проверку ещё раз") || slot.calls != 1 {
		t.Errorf("%d %s, запросов %d", response.Code, response.Body.String(), slot.calls)
	}
	file := repo.files[id]
	if file.CheckedAt != nil || file.RemarkCount != 0 || string(file.Remarks) != "[]" || file.CheckCount != 0 || file.Sheet != "Второй" {
		t.Errorf("записано: checked %v, замечаний %d %s, лист %q", file.CheckedAt, file.RemarkCount, file.Remarks, file.Sheet)
	}
	if items := markingList(t, server); items[0].Checked || items[0].Remarks != 0 {
		t.Errorf("список %+v", items[0])
	}
	if opened := decodeFile(t, markingGet(server, "/api/marking/files/1"), http.StatusOK); opened.Check != nil {
		t.Errorf("check в файле: %+v", opened.Check)
	}
}

// visionSlot — checkSlot со зрением: на запрос по фото отвечает photoReply.
type visionSlot struct {
	checkSlot
	photoReply string
	photos     int
}

func (m *visionSlot) Vision() bool { return true }
func (m *visionSlot) AskJSONImages(context.Context, string, string, []string) (string, error) {
	m.photos++
	return m.photoReply, nil
}

// onePhotoBook — xlsx: заголовок «Артикул», «Цвет» и картинка у строки 2.
func onePhotoBook(t *testing.T) []byte {
	t.Helper()
	book := excelize.NewFile()
	defer book.Close()
	header := []any{"Артикул", "Цвет"}
	if err := book.SetSheetRow("Sheet1", "A1", &header); err != nil {
		t.Fatal(err)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	if err := book.AddPictureFromBytes("Sheet1", "K2", &excelize.Picture{Extension: ".png", File: picture.Bytes()}); err != nil {
		t.Fatal(err)
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// Фото для проверки берутся из сохранённого исходника (лист файла).
func TestCheckMarkingFilePhotosFromSource(t *testing.T) {
	noTempLeft(t)
	data := onePhotoBook(t)
	server, repo := markingServer(repository.RoleAdmin)
	slot := &visionSlot{checkSlot: checkSlot{markingSlot: markingSlot{name: "checker"},
		reply: `{"items":[{"id":1,"field":"color","text":"в файле 蓝色","suggestion":"Голубой"}]}`}, photoReply: `{"value":"Темно-синий","sure":true}`}
	useSlots(server, repo, slot, &markingSlot{name: "second"})
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", bytes.NewReader(data), int64(len(data)))
	addFile(t, repo, "заказ.xlsx", `[{"sourceRow":2,"cells":{"color":{"source":"蓝色","value":"Синий","status":"fixed"}}}]`, key)
	response := markingSend(server, http.MethodPost, "/api/marking/files/1/check", "")
	if response.Code != http.StatusOK || slot.photos != 1 || !strings.Contains(response.Body.String(), `"suggestion":"Темно-синий","byPhoto":true`) {
		t.Errorf("%d %s, запросов по фото %d", response.Code, response.Body.String(), slot.photos)
	}
}

// Фото строк на странице файла — из сохранённого исходника .xls по листу файла: превью всех строк JSON, фото строки —
// PNG как в файле; у строки без фото — 404, номер не число — 400. Фото держатся в кэше: исходник уже удалён — отдаются.
// Файл без исходника — пустые превью.
func TestMarkingFilePhotos(t *testing.T) {
	noTempLeft(t)
	data, err := os.ReadFile(filepath.Join("..", "service", "marking", "testdata", "volkova_order.xls"))
	if err != nil {
		t.Fatal(err)
	}
	server, repo := markingServer(repository.RoleAdmin)
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xls", bytes.NewReader(data), int64(len(data)))
	id := addFile(t, repo, "заказ.xls", "[]", key)
	repo.files[id].Sheet = "Обработка"

	response := markingGet(server, "/api/marking/files/1/photos")
	var thumbs struct {
		Photos map[string]string `json:"photos"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &thumbs); response.Code != http.StatusOK || err != nil {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if len(thumbs.Photos) != 316 || !strings.HasPrefix(thumbs.Photos["6"], "data:image/jpeg;base64,") {
		t.Errorf("превью: %d, строка 6 %.40q", len(thumbs.Photos), thumbs.Photos["6"])
	}

	if err := repo.store.DeleteMarkingSource(context.Background(), key); err != nil {
		t.Fatal(err)
	}
	photo := markingGet(server, "/api/marking/files/1/photos/6")
	if photo.Code != http.StatusOK || photo.Header().Get("Content-Type") != "image/png" ||
		photo.Header().Get("Cache-Control") != "private, no-cache" || !bytes.HasPrefix(photo.Body.Bytes(), []byte("\x89PNG")) {
		t.Errorf("фото: %d %v %.20q", photo.Code, photo.Header(), photo.Body.String())
	}
	if response := markingGet(server, "/api/marking/files/1/photos/999"); response.Code != http.StatusNotFound {
		t.Errorf("строка без фото: %d %s", response.Code, response.Body.String())
	}
	for _, row := range []string{"abc", "0", "-1"} {
		if response := markingGet(server, "/api/marking/files/1/photos/"+row); response.Code != http.StatusBadRequest {
			t.Errorf("строка %q: %d %s", row, response.Code, response.Body.String())
		}
	}

	addFile(t, repo, "без исходника.xls", "[]", "")
	if response := markingGet(server, "/api/marking/files/2/photos"); response.Code != http.StatusOK || response.Body.String() != `{"photos":{}}` {
		t.Errorf("без исходника: %d %s", response.Code, response.Body.String())
	}
	if response := markingGet(server, "/api/marking/files/2/photos/2"); response.Code != http.StatusNotFound {
		t.Errorf("без исходника, фото строки: %d", response.Code)
	}
}

// Выгрузки в Excel, робота m-ark и отметки «Скопировать для сайта» больше нет: их маршруты — 404.
func TestRemovedMarkingRoutes(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	addFile(t, repo, "заказ.xlsx", "[]", "")
	for _, target := range []string{"/api/marking/files/1/export", "/api/marking/files/1/robot"} {
		if response := markingGet(server, target); response.Code != http.StatusNotFound {
			t.Errorf("%s: %d", target, response.Code)
		}
	}
	if response := markingSend(server, http.MethodPost, "/api/marking/files/1/exported", ""); response.Code != http.StatusNotFound {
		t.Errorf("exported: %d", response.Code)
	}
}

// Удаление убирает запись и исходник в R2.
func TestDeleteMarkingFile(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	decodeFile(t, serveMarking(server, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "")), http.StatusCreated)
	if objects, _ := repo.store.List(context.Background()); len(objects) != 1 {
		t.Fatalf("объектов %d", len(objects))
	}
	if response := serveHandler(http.MethodDelete, "/files/:id", "/files/1", "", server.deleteMarkingFile); response.Code != http.StatusNoContent {
		t.Fatalf("%d %s", response.Code, response.Body.String())
	}
	if objects, _ := repo.store.List(context.Background()); len(objects) != 0 || len(repo.files) != 0 {
		t.Errorf("осталось объектов %d, файлов %d", len(objects), len(repo.files))
	}
	if response := markingGet(server, "/api/marking/files/1"); response.Code != http.StatusNotFound {
		t.Errorf("после удаления: %d", response.Code)
	}
}

// /api/photos/:key исходники маркировок не отдаёт, даже вошедшему администратору.
func TestPhotosDoNotServeMarkingSources(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	server.photos = repo.store
	key, err := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", strings.NewReader("excel"), int64(len("excel")))
	if err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{"/api/photos/" + key, "/api/photos/" + url.PathEscape(key), "/api/photos/" + strings.TrimPrefix(key, "marking/")} {
		if response := markingGet(server, target); response.Code != http.StatusNotFound || strings.Contains(response.Body.String(), "excel") {
			t.Errorf("%s: %d %s", target, response.Code, response.Body.String())
		}
	}
}

func TestMarkingAISettings(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	// Слоты не настроены — выбора нет: models пустой массив.
	want := `{"first":{"name":"first","enabled":true,"available":false,"models":[]},"second":{"name":"second","enabled":true,"available":false,"models":[]},` +
		noPhoto + `}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}
	response = serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(`{"firstEnabled":true,"secondEnabled":false}`)))
	want = `{"first":{"name":"first","enabled":true,"available":false,"models":[]},"second":{"name":"second","enabled":false,"available":false,"models":[]},` +
		noPhoto + `}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("PUT: %d %s", response.Code, response.Body.String())
	}
	if repo.settings["marking_ai_first_enabled"] != "true" || repo.settings["marking_ai_second_enabled"] != "false" {
		t.Errorf("настройки %v", repo.settings)
	}
	response = serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(`модели`)))
	if response.Code != http.StatusBadRequest {
		t.Errorf("PUT не JSON: %d", response.Code)
	}
}

// Без одного из переключателей — 400 и настройки не трогаются (иначе пропущенный молча выключал бы модель).
func TestMarkingAISettingsRequiresBoth(t *testing.T) {
	for _, body := range []string{`{"firstEnabled":true}`, `{"secondEnabled":false}`, `{}`, `{"firstEnabled":null,"secondEnabled":true}`} {
		server, repo := markingServer(repository.RoleAdmin)
		response := serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(body)))
		if response.Code != http.StatusBadRequest || len(repo.settings) != 0 {
			t.Errorf("%s: %d %s, настройки %v", body, response.Code, response.Body.String(), repo.settings)
		}
	}
	server, repo := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(`{"firstEnabled":false,"secondEnabled":false}`)))
	if response.Code != http.StatusOK || repo.settings["marking_ai_first_enabled"] != "false" || repo.settings["marking_ai_second_enabled"] != "false" {
		t.Errorf("оба: %d %s, настройки %v", response.Code, response.Body.String(), repo.settings)
	}
}

// Выбор модели слота для маркировок: не задано — модель агента; не из списка — 400 и ничего не сохранено; без моделей
// в запросе выбор не сбрасывается.
func TestMarkingAIModels(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	claude := []string{"claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"}
	deepseek := []string{"deepseek-flash", "deepseek-v4-pro"}
	slot := func(name string, models []string) *checkSlot {
		return &checkSlot{markingSlot: markingSlot{name: name, models: models}}
	}
	useSlots(server, repo, slot("claude-sonnet-5-6", claude), slot("deepseek-v4-pro", deepseek),
		slot("claude-opus-5-6", claude), slot("deepseek-flash", deepseek))
	put := func(body string) *httptest.ResponseRecorder {
		return serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(body)))
	}

	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	want := `{"first":{"name":"claude-sonnet-5-6","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-6","claude-opus-5-6"]},` +
		`"second":{"name":"deepseek-v4-pro","enabled":true,"available":true,"models":["deepseek-flash","deepseek-v4-pro"]},` + noPhoto + `}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}

	response = put(`{"firstEnabled":true,"secondEnabled":false,"firstModel":"claude-opus-5-6","secondModel":""}`)
	want = `{"first":{"name":"claude-opus-5-6","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-6","claude-opus-5-6"]},` +
		`"second":{"name":"deepseek-v4-pro","enabled":false,"available":true,"models":["deepseek-flash","deepseek-v4-pro"]},` + noPhoto + `}`
	if response.Code != http.StatusOK || response.Body.String() != want {
		t.Errorf("PUT: %d %s", response.Code, response.Body.String())
	}
	saved := map[string]string{"marking_ai_first_enabled": "true", "marking_ai_second_enabled": "false", "marking_ai_first_model": "claude-opus-5-6"}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("настройки %v", repo.settings)
	}

	// Модель не из списка слота — 400 с полем, ни переключатели, ни вторая модель не сохранены.
	for body, field := range map[string]string{
		`{"firstEnabled":false,"secondEnabled":true,"firstModel":"claude-haiku-5-5","secondModel":"claude-opus-5-6"}`: "secondModel",
		`{"firstEnabled":false,"secondEnabled":true,"firstModel":"deepseek-flash","secondModel":"deepseek-flash"}`:    "firstModel",
	} {
		response := put(body)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"`+field+`"`) ||
			!strings.Contains(response.Body.String(), "в этом слоте выбрать нельзя") {
			t.Errorf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("записано при ошибке: %v", repo.settings)
	}

	// Без моделей выбор не сбрасывается.
	response = put(`{"firstEnabled":true,"secondEnabled":true}`)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"first":{"name":"claude-opus-5-6"`) ||
		repo.settings["marking_ai_first_model"] != "claude-opus-5-6" {
		t.Errorf("без моделей: %d %s, настройки %v", response.Code, response.Body.String(), repo.settings)
	}
}

// noPhoto — настройки оценки по фото, когда ни одна модель слотов не смотрит фото: Sonnet по умолчанию недоступен.
const noPhoto = `"photo":{"name":"claude-sonnet-5-6","enabled":true,"available":false,"models":[]}`

// Оценка по фото: выбор — модели слотов со зрением; photoEnabled и photoModel меняют настройку, модель не из выбора —
// 400 с полем photoModel и ничего не сохранено.
func TestMarkingAIPhoto(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	claude := []string{"claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"}
	slot := func(name string) *visionSlot {
		return &visionSlot{checkSlot: checkSlot{markingSlot: markingSlot{name: name, models: claude}}}
	}
	useSlots(server, repo, slot("claude-sonnet-5-6"), &markingSlot{name: "second"}, slot("claude-haiku-5-5"))
	put := func(body string) *httptest.ResponseRecorder {
		return serveMarking(server, true, httptest.NewRequest(http.MethodPut, "/api/marking/ai", strings.NewReader(body)))
	}

	response := serveMarking(server, true, httptest.NewRequest(http.MethodGet, "/api/marking/ai", nil))
	want := `"photo":{"name":"claude-sonnet-5-6","enabled":true,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-6"]}}`
	if response.Code != http.StatusOK || !strings.HasSuffix(response.Body.String(), want) {
		t.Errorf("GET: %d %s", response.Code, response.Body.String())
	}

	response = put(`{"firstEnabled":true,"secondEnabled":true,"photoEnabled":false,"photoModel":"claude-haiku-5-5"}`)
	want = `"photo":{"name":"claude-haiku-5-5","enabled":false,"available":true,"models":["claude-haiku-5-5","claude-sonnet-5-6"]}}`
	if response.Code != http.StatusOK || !strings.HasSuffix(response.Body.String(), want) {
		t.Errorf("PUT: %d %s", response.Code, response.Body.String())
	}
	saved := map[string]string{"marking_ai_first_enabled": "true", "marking_ai_second_enabled": "true",
		"marking_photo_enabled": "false", "marking_photo_model": "claude-haiku-5-5"}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("настройки %v", repo.settings)
	}

	response = put(`{"firstEnabled":false,"secondEnabled":false,"photoEnabled":true,"photoModel":"claude-opus-5-6"}`)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"photoModel"`) {
		t.Errorf("модель не из выбора: %d %s", response.Code, response.Body.String())
	}
	if !maps.Equal(repo.settings, saved) {
		t.Errorf("записано при ошибке: %v", repo.settings)
	}
}

// Лист шире 200 столбцов — 400 с полем file.
func TestCreateMarkingFileTooWide(t *testing.T) {
	book := excelize.NewFile()
	defer book.Close()
	row := []any{"Артикул"}
	for len(row) < 201 {
		row = append(row, "x")
	}
	if err := book.SetSheetRow(book.GetSheetName(0), "A1", &row); err != nil {
		t.Fatal(err)
	}
	if err := book.SetCellStr(book.GetSheetName(0), "A2", "A1"); err != nil {
		t.Fatal(err)
	}
	buffer, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	server, _ := markingServer(repository.RoleAdmin)
	response := serveMarking(server, true, multipartRequest(t, "широкий.xlsx", buffer.Bytes(), ""))
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"field":"file"`) ||
		!strings.Contains(response.Body.String(), "200 столбцов") {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
}

// Проверено программой по строкам: после проверки — строки без вопросов и замечаний; сохранение той же таблицы
// счётчик не меняет, правка значения строки сбрасывает её, возврат значения — возвращает; замечание к строке — минус
// строка. Смена листа сбрасывает счётчик.
func TestMarkingCheckedRows(t *testing.T) {
	server, repo, _ := checkServer(`{"items":[]}`)
	id := addFile(t, repo, "заказ.xlsx", checkRowsJSON, "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	checkedRows := func() int {
		t.Helper()
		return markingList(t, server)[0].CheckedRows
	}
	if checkedRows() != 0 {
		t.Fatal("до проверки — 0")
	}
	if response := markingSend(server, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if got := checkedRows(); got != 2 {
		t.Fatalf("после проверки: %d", got)
	}
	// Таблица — как её отдаёт страница файла (с ячейками правила).
	opened := decodeFile(t, markingGet(server, path), http.StatusOK)
	encoded, _ := json.Marshal(opened.Rows)
	table := fullRows(t, string(encoded))
	save := func(rows string, remarks string) {
		t.Helper()
		body := `{"sheet":"Sheet1","rows":` + rows + remarks + `}`
		if response := markingSend(server, http.MethodPut, path, body); response.Code != http.StatusOK {
			t.Fatalf("сохранение: %d %s", response.Code, response.Body.String())
		}
	}
	save(table, "")
	if got := checkedRows(); got != 2 {
		t.Errorf("та же таблица: %d", got)
	}
	edited := strings.Replace(table, `"37-1, 36-3"`, `"37-2, 36-3"`, 1)
	if edited == table {
		t.Fatal("значение для правки не найдено")
	}
	save(edited, "")
	if got := checkedRows(); got != 1 {
		t.Errorf("правка строки: %d", got)
	}
	save(table, "")
	if got := checkedRows(); got != 2 {
		t.Errorf("возврат значения: %d", got)
	}
	save(table, `,"remarks":[{"rows":[5],"field":"usage","text":"?","byPhoto":false}]`)
	if got := checkedRows(); got != 1 {
		t.Errorf("замечание к строке 5: %d", got)
	}
	// Без поля remarks замечания берутся из сохранённых в БД: строка 5 по-прежнему не проверена.
	save(table, "")
	if got := checkedRows(); got != 1 {
		t.Errorf("сохранение без remarks: %d", got)
	}

	file := repo.files[id]
	file.SentCount, file.ProcessingCount = 1, 1
	changed := repository.MarkingFile{ID: id, Sheets: repository.JSON(`["Sheet1","Второй"]`), Sheet: "Второй", TableRows: repository.JSON("[]")}
	if err := repo.ReplaceMarkingSheet(context.Background(), &changed); err != nil {
		t.Fatal(err)
	}
	if item := markingList(t, server)[0]; item.CheckedRows != 0 || item.Sent != 0 || item.Processing != 0 || item.Received != 0 || file.CheckedRows != nil {
		t.Errorf("смена листа: %+v, отпечатки %s", item, file.CheckedRows)
	}
}

// Администратор поменял правило маркировок после проверки: ячейки правила получили другие значения, но сохранение
// той же таблицы строку не сбрасывает; ручная правка ячейки правила — сбрасывает.
func TestMarkingCheckedRowsRuleChange(t *testing.T) {
	server, repo, _ := checkServer(`{"items":[]}`)
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", ""), "")
	rulesApplied(repo, id)
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	checkedRows := func() int {
		t.Helper()
		return markingList(t, server)[0].CheckedRows
	}
	if response := markingSend(server, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if got := checkedRows(); got != 1 {
		t.Fatalf("после проверки: %d", got)
	}
	opened := decodeFile(t, markingGet(server, path), http.StatusOK)
	encoded, _ := json.Marshal(opened.Rows)
	table := string(encoded)

	var rules marking.Rules
	if err := json.Unmarshal(markingGet(server, "/api/marking/rules").Body.Bytes(), &rules); err != nil {
		t.Fatal(err)
	}
	rules.Groups[0].Small, rules.Groups[0].Women = "6403911900", "6403919900"
	rules.Adult.Document.Number = "ЕАЭС № НОВЫЙ-1"
	body, _ := json.Marshal(rules)
	if response := markingSend(server, http.MethodPut, "/api/marking/rules", string(body)); response.Code != http.StatusOK {
		t.Fatalf("правило: %d %s", response.Code, response.Body.String())
	}

	save := func(rows string) []marking.Row {
		t.Helper()
		response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+rows+`}`)
		var saved struct {
			Rows []marking.Row `json:"rows"`
		}
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &saved) != nil || len(saved.Rows) != 1 {
			t.Fatalf("сохранение: %d %s", response.Code, response.Body.String())
		}
		return saved.Rows
	}
	// Таблица со старыми значениями правила — сервер пересчитал их по новому правилу.
	saved := save(table)
	if tnved := saved[0].Cells["tnved"]; tnved.Value != "36: 6403911900; 38: 6403919900" || tnved.By != marking.ByRule {
		t.Fatalf("правило не пересчитано: %+v", tnved)
	}
	if document := saved[0].Cells["document"]; !strings.Contains(document.Value, "НОВЫЙ-1") {
		t.Fatalf("документ не пересчитан: %+v", document)
	}
	if got := checkedRows(); got != 1 {
		t.Errorf("смена правила: %d, ожидалась 1", got)
	}
	// Таблица, открытая после смены правила, — тоже.
	encoded, _ = json.Marshal(decodeFile(t, markingGet(server, path), http.StatusOK).Rows)
	save(string(encoded))
	if got := checkedRows(); got != 1 {
		t.Errorf("таблица после смены правила: %d, ожидалась 1", got)
	}

	human := saved[0]
	human.Cells["tnved"] = marking.Cell{Value: "6403999999", Status: marking.StatusOK, By: marking.ByHuman}
	encoded, _ = json.Marshal([]marking.Row{human})
	save(string(encoded))
	if got := checkedRows(); got != 0 {
		t.Errorf("ручная правка ТН ВЭД: %d, ожидался 0", got)
	}
}

// ruleKeys — ключи полей правила маркировок: клиенту они не приходят.
var ruleKeys = []string{"document", "producer", "kpved", "tnved", "gpc"}

// ruleKeysIn — какие ключи полей правила есть в JSON ответа (поле, ячейка или замечание по нему).
func ruleKeysIn(body string) []string {
	var found []string
	for _, key := range ruleKeys {
		if strings.Contains(body, `"`+key+`"`) {
			found = append(found, key)
		}
	}
	return found
}

// ruleAskRow — строка, где вопросы только в столбцах правила: сочетания «Кожа» + «Валенки» в правиле нет (КП ВЭД, ТН ВЭД
// и GPC — вопросы), остальное заполнено и проверка программой замечаний не даёт.
func ruleAskRow(t *testing.T) string {
	t.Helper()
	return fullRows(t, `[{"sourceRow":2,"cells":{"upper":{"value":"Кожа","status":"ok"},"kind":{"value":"Валенки","status":"ok"},`+
		`"child":{"value":"Нет","status":"ok"},"gender":{"value":"Женский","status":"ok"},"usage":{"value":"Зимняя обувь","status":"ok"},`+
		`"sizes":{"value":"36-1","status":"ok"},"totalPairs":{"value":"1","status":"ok"},`+siteCellsJSON+`}}]`)
}

// withChecker — server, у которого первый слот маркировок — сценарная проверка без замечаний (ИИ не вызывается).
func withChecker(server *Server, repo *markingRepository) *Server {
	useSlots(server, repo, &checkSlot{markingSlot: markingSlot{name: "checker"}, reply: `{"items":[]}`}, &markingSlot{name: "second"})
	return server
}

// markingDone — успех без тела через Router: 204 gin отправляет только после журнала действий, которому нужна БД (в
// тестах её нет), поэтому в записи ответа код по умолчанию 200 и тела нет. Сам код 204 проверяет serveHandler.
func markingDone(response *httptest.ResponseRecorder) bool {
	return response.Code == http.StatusOK && response.Body.Len() == 0
}

// Клиент не получает полей правила маркировок ни в одном ответе: ни в списке полей, ни в ячейках строк, ни в
// замечаниях проверки; поля «Нет» (знаки) остаются. Администратору и импортеру поля правила приходят.
func TestMarkingClientHidesRuleFields(t *testing.T) {
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", ""), "")
	now := time.Now()
	repo.files[id].CheckedAt = &now
	repo.files[id].Remarks = repository.JSON(`[{"rows":[2],"field":"kpved","text":"код?","byPhoto":false},{"rows":[2],"field":"usage","text":"сезон?","byPhoto":false}]`)
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	client := withChecker(as(repo, 1, repository.RoleClient), repo)

	response := markingGet(client, path)
	opened := decodeFile(t, response, http.StatusOK)
	if found := ruleKeysIn(response.Body.String()); found != nil {
		t.Errorf("GET клиента: поля правила %v", found)
	}
	if len(opened.Rows) != 1 || opened.Rows[0].Cells["circulationMark"].Value != "Нет" || opened.Check == nil ||
		len(opened.Check.Remarks) != 1 || opened.Check.Remarks[0].Field != "usage" || len(opened.Fields) != 17 {
		t.Errorf("GET клиента: %+v", opened)
	}
	for _, role := range []string{repository.RoleAdmin, repository.RoleImporter} {
		if found := ruleKeysIn(markingGet(as(repo, 1, role), path).Body.String()); len(found) != len(ruleKeys) {
			t.Errorf("GET %s: поля правила %v", role, found)
		}
	}

	rows := leatherBootsRow(t, "Женский", "36-1, 38-1", "")
	response = markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+rows+`}`)
	if found := ruleKeysIn(response.Body.String()); response.Code != http.StatusOK || found != nil || !strings.Contains(response.Body.String(), "circulationMark") {
		t.Errorf("PUT клиента: %d %v %s", response.Code, found, response.Body.String())
	}
	if found := ruleKeysIn(markingSend(as(repo, 1, repository.RoleImporter), http.MethodPut, path, `{"sheet":"Sheet1","rows":`+rows+`}`).Body.String()); len(found) != len(ruleKeys) {
		t.Errorf("PUT импортера: поля правила %v", found)
	}

	response = markingSend(client, http.MethodPost, path+"/check", "")
	if found := ruleKeysIn(response.Body.String()); response.Code != http.StatusOK || found != nil {
		t.Errorf("проверка клиента: %d %v %s", response.Code, found, response.Body.String())
	}

	response = serveMarking(client, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), ""))
	created := decodeFile(t, response, http.StatusCreated)
	if found := ruleKeysIn(response.Body.String()); found != nil || created.Sheet != "Sheet1" {
		t.Errorf("создание клиентом: %v лист %q", found, created.Sheet)
	}
	response = markingSend(client, http.MethodPost, "/api/marking/files/"+strconv.FormatInt(created.ID, 10)+"/sheet", `{"sheet":"Второй"}`)
	if changed := decodeFile(t, response, http.StatusOK); ruleKeysIn(response.Body.String()) != nil || len(changed.Rows) != 2 {
		t.Errorf("смена листа клиентом: %s", response.Body.String())
	}
}

// Клиент сохраняет таблицу: присланные им ячейки правила игнорируются, сохранённые (ручная правка импортера) остаются;
// замечания по полям правила из присланного списка отбрасываются, сохранённые — остаются.
func TestMarkingClientSaveKeepsRuleCells(t *testing.T) {
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", `,"kpved":{"value":"мой код","status":"ok","by":"человек"}`), "")
	repo.files[id].Remarks = repository.JSON(`[{"rows":[2],"field":"tnved","text":"сверить","byPhoto":false}]`)
	rulesApplied(repo, id)
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	client := as(repo, 1, repository.RoleClient)
	stored := func(where string) {
		t.Helper()
		var rows []marking.Row
		if err := json.Unmarshal(repo.files[id].TableRows, &rows); err != nil || len(rows) != 1 {
			t.Fatalf("%s: %v %s", where, err, repo.files[id].TableRows)
		}
		ruleCellsMatch(t, where, rows[0].Cells, map[string]marking.Cell{
			"kpved": {Value: "мой код", Status: marking.StatusOK, By: marking.ByHuman},
			"gpc":   {Value: "10001076", Status: marking.StatusOK, By: marking.ByRule},
		})
	}

	sent := leatherBootsRow(t, "Женский", "36-1, 38-1", `,"kpved":{"value":"код клиента","status":"ok","by":"человек"}`)
	remarks := `[{"rows":[2],"field":"kpved","text":"от клиента","byPhoto":false},{"rows":[2],"field":"usage","text":"сезон?","byPhoto":false}]`
	if response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+sent+`,"remarks":`+remarks+`}`); response.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", response.Code, response.Body.String())
	}
	stored("ячейка правила от клиента")
	var saved []marking.Remark
	if err := json.Unmarshal(repo.files[id].Remarks, &saved); err != nil || len(saved) != 2 || repo.files[id].RemarkCount != 2 ||
		!slices.ContainsFunc(saved, func(r marking.Remark) bool { return r.Field == "usage" }) ||
		!slices.ContainsFunc(saved, func(r marking.Remark) bool { return r.Field == "tnved" && r.Text == "сверить" }) {
		t.Errorf("замечания %s, число %d", repo.files[id].Remarks, repo.files[id].RemarkCount)
	}

	// Таблица, как её видит клиент (без ячеек правила), — правка импортера тоже остаётся.
	var opened struct {
		Rows []marking.Row `json:"rows"`
	}
	json.Unmarshal(markingGet(client, path).Body.Bytes(), &opened)
	encoded, _ := json.Marshal(opened.Rows)
	if response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+string(encoded)+`}`); response.Code != http.StatusOK {
		t.Fatalf("PUT без ячеек правила: %d %s", response.Code, response.Body.String())
	}
	stored("без ячеек правила")
}

// «Наименование» клиенту не показывается и от него не принимается: импортер вписал его в проверенный заказ — проверка
// не устарела; клиент открывает заказ — ни поля, ни ячейки, ни замечания по нему; администратор и импортер их видят.
// Клиент сохраняет таблицу без ячейки и со своей ячейкой — в базе остаётся значение импортера, в ответе ячейки нет.
func TestMarkingClientHidesName(t *testing.T) {
	const importerName = "Ботинки женские кожаные"
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", ""), "")
	path := markingPath(id)
	client := withChecker(as(repo, 1, repository.RoleClient), repo)
	importer := as(repo, 1, repository.RoleImporter)
	if response := markingSend(client, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if repo.files[id].CheckedCount != 1 {
		t.Fatalf("проверено строк %d, ожидалась 1", repo.files[id].CheckedCount)
	}

	// Импортер вписывает наименование — проверка не устарела, строка остаётся проверенной.
	named := leatherBootsRow(t, "Женский", "36-1, 38-1", `,"name":{"value":"`+importerName+`","status":"fixed","by":"человек"}`)
	response := markingSend(importer, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+named+`}`)
	var saved struct {
		Stale bool `json:"stale"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &saved); err != nil || response.Code != http.StatusOK || saved.Stale || repo.files[id].CheckedCount != 1 {
		t.Fatalf("PUT импортера: %d %s, проверено %d", response.Code, response.Body.String(), repo.files[id].CheckedCount)
	}
	repo.files[id].Remarks = repository.JSON(`[{"rows":[2],"field":"name","text":"уточнить","byPhoto":false},{"rows":[2],"field":"usage","text":"сезон?","byPhoto":false}]`)

	opened := decodeFile(t, markingGet(client, path), http.StatusOK)
	for _, field := range opened.Fields {
		if field.Key == "name" {
			t.Error("GET клиента: поле «Наименование»")
		}
	}
	if cell, ok := opened.Rows[0].Cells["name"]; ok || opened.Rows[0].Cells["brand"].Value != "BONAVI" {
		t.Errorf("GET клиента: ячейка наименования %+v (есть %v), ячейки %+v", cell, ok, opened.Rows[0].Cells)
	}
	if opened.Check == nil || len(opened.Check.Remarks) != 1 || opened.Check.Remarks[0].Field != "usage" {
		t.Errorf("GET клиента: замечания %+v", opened.Check)
	}
	for _, role := range []string{repository.RoleAdmin, repository.RoleImporter} {
		file := decodeFile(t, markingGet(as(repo, 1, role), path), http.StatusOK)
		hasField := false
		for _, field := range file.Fields {
			hasField = hasField || field.Key == "name"
		}
		if !hasField || file.Rows[0].Cells["name"].Value != importerName {
			t.Errorf("GET %s: поле %v, ячейка %+v", role, hasField, file.Rows[0].Cells["name"])
		}
	}

	// Клиент сохраняет таблицу, как её видит (без ячейки), и со своей ячейкой.
	without, err := json.Marshal(opened.Rows)
	if err != nil {
		t.Fatal(err)
	}
	withOwn := leatherBootsRow(t, "Женский", "36-1, 38-1", `,"name":{"value":"от клиента","status":"fixed","by":"человек"}`)
	// Клиент присылает и своё замечание по «Наименованию» — оно отбрасывается, сохранённое остаётся.
	sentRemarks := `[{"rows":[2],"field":"usage","text":"сезон?","byPhoto":false},{"rows":[2],"field":"name","text":"от клиента","byPhoto":false}]`
	for where, rows := range map[string]string{"без ячейки": string(without), "своя ячейка": withOwn} {
		response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+rows+`,"remarks":`+sentRemarks+`}`)
		var body struct {
			Rows []marking.Row `json:"rows"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK || len(body.Rows) != 1 {
			t.Fatalf("%s: PUT клиента %d %s", where, response.Code, response.Body.String())
		}
		if cell, ok := body.Rows[0].Cells["name"]; ok {
			t.Errorf("%s: в ответе клиенту ячейка наименования %+v", where, cell)
		}
		var stored []marking.Row
		if err := json.Unmarshal(repo.files[id].TableRows, &stored); err != nil || len(stored) != 1 {
			t.Fatalf("%s: %v %s", where, err, repo.files[id].TableRows)
		}
		ruleCellsMatch(t, where, stored[0].Cells, map[string]marking.Cell{"name": {Value: importerName, Status: marking.StatusFixed, By: marking.ByHuman}})
		var remarks []marking.Remark
		if err := json.Unmarshal(repo.files[id].Remarks, &remarks); err != nil || len(remarks) != 2 ||
			!slices.ContainsFunc(remarks, func(r marking.Remark) bool { return r.Field == "name" && r.Text == "уточнить" }) ||
			!slices.ContainsFunc(remarks, func(r marking.Remark) bool { return r.Field == "usage" }) {
			t.Errorf("%s: замечания %s", where, repo.files[id].Remarks)
		}
	}
}

// Отправка на модерацию клиентом-владельцем: до проверки, с вопросом в поле сайта — 400; вопросы только в столбцах
// правила отправке не мешают; успех — 204 и sent_count = row_count.
func TestMarkingClientSubmit(t *testing.T) {
	const notReady = "Отправить можно, когда все строки заполнены и проверка прошла без замечаний"
	_, repo := markingServer(repository.RoleClient)
	asks := addFile(t, repo, "вопросы.xlsx", fullRows(t, twoRowsJSON), "")
	ready := addFile(t, repo, "готов.xlsx", ruleAskRow(t), "")
	client := withChecker(as(repo, 1, repository.RoleClient), repo)
	submit := func(server *Server, id int64) *httptest.ResponseRecorder {
		return markingSend(server, http.MethodPost, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/submit", "")
	}

	for id, want := range map[int64]string{asks: notReady, ready: "Сначала проверьте таблицу: нажмите «Проверить»"} {
		if response := submit(client, id); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), want) {
			t.Errorf("до проверки %d: %d %s", id, response.Code, response.Body.String())
		}
		if response := markingSend(client, http.MethodPost, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/check", ""); response.Code != http.StatusOK {
			t.Fatalf("проверка %d: %d %s", id, response.Code, response.Body.String())
		}
	}
	if response := submit(client, asks); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), notReady) || repo.files[asks].SentCount != 0 {
		t.Errorf("с вопросами: %d %s", response.Code, response.Body.String())
	}
	if response := submit(client, ready); !markingDone(response) || repo.files[ready].SentCount != 1 {
		t.Errorf("готовый: %d %s, sent %d", response.Code, response.Body.String(), repo.files[ready].SentCount)
	}

	// Код ответа — 204.
	repo.files[ready].SentCount = 0
	if response := serveHandler(http.MethodPost, "/files/:id/submit", "/files/"+strconv.FormatInt(ready, 10)+"/submit", "", client.submitMarkingFile); response.Code != http.StatusNoContent || repo.files[ready].SentCount != 1 {
		t.Errorf("код: %d %s", response.Code, response.Body.String())
	}
}

// sentOrder — заказ клиента 1 (готов и отправлен на модерацию) в repo; repo — только с ним.
func sentOrder(t *testing.T) (*markingRepository, int64) {
	t.Helper()
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
	repo.users[1] = repository.User{ID: 1, Name: "Клиент", Role: repository.RoleClient}
	client := withChecker(as(repo, 1, repository.RoleClient), repo)
	if response := markingSend(client, http.MethodPost, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
		t.Fatalf("отправка: %d %s", response.Code, response.Body.String())
	}
	return repo, id
}

// Заказ на модерации: клиент только смотрит (изменения — 409); импортер (не владелец) видит его в списке, свободный
// только смотрит (правка — 403), взяв в работу — работает с ним со столбцами правила, но не удаляет и не меняет лист
// (403); другой клиент — 404, как чужой. Неотправленный заказ клиента импортеру не виден.
func TestMarkingSentOrder(t *testing.T) {
	repo, id := sentOrder(t)
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	client := withChecker(as(repo, 1, repository.RoleClient), repo)
	response := markingGet(client, path)
	if decodeFile(t, response, http.StatusOK); !strings.Contains(response.Body.String(), `"sent":true`) {
		t.Errorf("GET клиента: %s", response.Body.String())
	}
	if response := markingGet(client, path+"/photos"); response.Code != http.StatusOK {
		t.Errorf("фото клиента: %d %s", response.Code, response.Body.String())
	}
	before := *repo.files[id]
	for _, route := range []struct{ method, target, body string }{
		{http.MethodPut, path, `{"sheet":"Sheet1","rows":` + ruleAskRow(t) + `}`},
		{http.MethodDelete, path, ""},
		{http.MethodPost, path + "/check", ""},
		{http.MethodPost, path + "/sheet", `{"sheet":"Второй"}`},
		{http.MethodPost, path + "/photo-kinds", ""},
		{http.MethodPost, path + "/photo-names", ""},
		{http.MethodPost, path + "/rules", ""},
		{http.MethodPost, path + "/submit", ""},
		{http.MethodPost, path + "/rows", ""},
		{http.MethodPost, path + "/rows/2/photo", ""},
	} {
		response := markingSend(client, route.method, route.target, route.body)
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Заказ на модерации: изменения недоступны") {
			t.Errorf("клиент %s %s: %d %s", route.method, route.target, response.Code, response.Body.String())
		}
	}
	if !reflectEqualFile(before, *repo.files[id]) || len(repo.files) != 1 {
		t.Fatal("клиент изменил заказ на модерации")
	}

	importer := as(repo, 2, repository.RoleImporter)
	if items := markingList(t, importer); len(items) != 1 || items[0].ID != id || items[0].Sent != 1 || items[0].CreatedBy == nil || *items[0].CreatedBy != 1 {
		t.Errorf("список импортера: %+v", items)
	}
	response = markingGet(importer, path)
	if decodeFile(t, response, http.StatusOK); len(ruleKeysIn(response.Body.String())) != len(ruleKeys) {
		t.Errorf("GET импортера без полей правила: %s", response.Body.String())
	}
	if response := markingSend(importer, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusForbidden ||
		!strings.Contains(response.Body.String(), "Сначала возьмите заказ в работу") || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("PUT импортера до взятия: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(importer, http.MethodPost, path+"/take", ""); !markingDone(response) {
		t.Fatalf("взять: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(importer, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Errorf("PUT импортера: %d %s", response.Code, response.Body.String())
	}
	for _, route := range []struct{ method, target, body string }{
		{http.MethodDelete, path, ""},
		{http.MethodPost, path + "/sheet", `{"sheet":"Второй"}`},
	} {
		if response := markingSend(importer, route.method, route.target, route.body); response.Code != http.StatusForbidden || len(repo.files) != 1 {
			t.Errorf("импортер %s %s: %d %s", route.method, route.target, response.Code, response.Body.String())
		}
	}
	// Модератор (не владелец) отправленный заказ не видит.
	expectHidden(t, "модератор", as(repo, 3, repository.RoleModerator), repo, id)
	expectHidden(t, "другой клиент", as(repo, 4, repository.RoleClient), repo, id)

	_, unsent := markingServer(repository.RoleClient)
	other := addFile(t, unsent, "черновик.xlsx", ruleAskRow(t), "")
	expectHidden(t, "импортер, неотправленный заказ", as(unsent, 2, repository.RoleImporter), unsent, other)
}

// Возврат с модерации: импортер, который ведёт заказ, или администратор; заказ не на модерации — 409; после возврата
// заказ остаётся за импортером (виден, только чтение), клиент снова правит.
func TestMarkingReturnOrder(t *testing.T) {
	repo, id := sentOrder(t)
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	client := as(repo, 1, repository.RoleClient)
	importer := as(repo, 2, repository.RoleImporter)
	for _, role := range []string{repository.RoleClient, repository.RoleModerator} {
		response := markingSend(as(repo, 1, role), http.MethodPost, path+"/return", "")
		if response.Code != http.StatusForbidden || repo.files[id].SentCount != 1 {
			t.Errorf("возврат %s: %d %s", role, response.Code, response.Body.String())
		}
	}
	if response := markingSend(importer, http.MethodPost, path+"/take", ""); !markingDone(response) {
		t.Fatalf("взять: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(importer, http.MethodPost, path+"/return", ""); !markingDone(response) || repo.files[id].SentCount != 0 {
		t.Fatalf("возврат импортером: %d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
	if response := markingGet(importer, path); response.Code != http.StatusOK {
		t.Errorf("импортер после возврата: %d", response.Code)
	}
	if response := markingSend(importer, http.MethodPost, path+"/return", ""); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Заказ на доработке у клиента") {
		t.Errorf("повторный возврат импортером: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(as(repo, 2, repository.RoleAdmin), http.MethodPost, path+"/return", ""); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Заказ не на модерации") {
		t.Errorf("возврат неотправленного: %d %s", response.Code, response.Body.String())
	}
	if opened := decodeFile(t, markingGet(client, path), http.StatusOK); opened.ReturnedAt == nil || opened.Sent {
		t.Errorf("файл после возврата: returnedAt %v, sent %v", opened.ReturnedAt, opened.Sent)
	}
	if item := markingList(t, client)[0]; item.ReturnedAt == nil || item.Sent != 0 {
		t.Errorf("список после возврата: %+v", item)
	}
	if response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Errorf("PUT клиента после возврата: %d %s", response.Code, response.Body.String())
	}
	// Отправлен снова — пометки о возврате нет.
	if response := markingSend(client, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
		t.Fatalf("повторная отправка: %d %s", response.Code, response.Body.String())
	}
	if opened := decodeFile(t, markingGet(client, path), http.StatusOK); opened.ReturnedAt != nil || !opened.Sent {
		t.Errorf("файл после повторной отправки: returnedAt %v, sent %v", opened.ReturnedAt, opened.Sent)
	}
	if item := markingList(t, client)[0]; item.ReturnedAt != nil {
		t.Errorf("список после повторной отправки: %+v", item)
	}

	// Код ответа — 204.
	repo.files[id].SentCount = 1
	if response := serveHandler(http.MethodPost, "/files/:id/return", path[len("/api/marking"):]+"/return", "", importer.returnMarkingFile); response.Code != http.StatusNoContent || repo.files[id].SentCount != 0 {
		t.Errorf("код: %d %s", response.Code, response.Body.String())
	}
}

// Гонка «возврат ↔ отзыв клиентом»: заказ снят с модерации между проверкой и отметкой возврата — 409, пометки о
// возврате нет.
func TestMarkingReturnRace(t *testing.T) {
	repo, id := sentOrder(t)
	repo.beforeReturned = func() { repo.files[id].SentCount = 0 } // как WithdrawMarkingFile: returned_at не трогает
	response := markingSend(as(repo, 5, repository.RoleAdmin), http.MethodPost, markingPath(id)+"/return", "")
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Заказ не на модерации") {
		t.Errorf("%d %s", response.Code, response.Body.String())
	}
	if file := repo.files[id]; file.ReturnedAt != nil || file.SentCount != 0 {
		t.Errorf("после гонки: returnedAt %v, sent %d", file.ReturnedAt, file.SentCount)
	}
}

// Счётчики списка клиента — без столбцов правила: заказ, где вопросы только в правиле, у клиента готов и проверен
// целиком, у администратора — с вопросами. Отправленный заказ у всех ролей проверен целиком, а «готово» (ready) и
// «с вопросами» (waiting) — настоящие числа для зрителя.
func TestMarkingClientListCounts(t *testing.T) {
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", "[]", "")
	rulesApplied(repo, id)
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	repo.files[id].Remarks = repository.JSON(`[{"rows":[2],"field":"kpved","text":"код?","byPhoto":false}]`)
	client := withChecker(as(repo, 1, repository.RoleClient), repo)
	if response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	repo.files[id].Remarks = repository.JSON(`[{"rows":[2],"field":"kpved","text":"код?","byPhoto":false}]`)
	repo.files[id].RemarkCount = 1
	if item := markingList(t, client)[0]; item.Rows != 1 || item.Ready != 1 || item.Ask != 0 || item.CheckedRows != 1 || item.Remarks != 0 || !item.Checked || item.Waiting != 0 {
		t.Errorf("клиент: %+v", item)
	}
	if item := markingList(t, as(repo, 2, repository.RoleAdmin))[0]; item.Ready != 0 || item.Ask != 3 || item.CheckedRows != 0 || item.Remarks != 1 || item.Waiting != 1 {
		t.Errorf("администратор: %+v", item)
	}

	// Отправлен: проверен у всех, ready и waiting — по настоящим счётчикам зрителя; в базе
	// счётчики прежние.
	repo.files[id].SentCount = 1
	if item := markingList(t, client)[0]; item.Rows != 1 || item.Ready != 1 || item.CheckedRows != 1 || item.Waiting != 0 || item.Sent != 1 || item.Ask != 0 || item.Remarks != 0 {
		t.Errorf("клиент, отправлен: %+v", item)
	}
	for _, role := range []string{repository.RoleAdmin, repository.RoleImporter} {
		if item := markingList(t, as(repo, 2, role))[0]; item.Rows != 1 || item.Ready != 0 || item.CheckedRows != 1 || item.Waiting != 1 || item.Sent != 1 || item.Ask != 3 || item.Remarks != 1 {
			t.Errorf("%s, отправлен: %+v", role, item)
		}
	}
	if file := repo.files[id]; file.ReadyCount != 0 || file.CheckedCount != 0 {
		t.Errorf("счётчики в базе: ready %d, checked %d", file.ReadyCount, file.CheckedCount)
	}

	// Вторая строка с вопросом не из правила: у клиента по его счёту готова 1 из 2, waiting 1 — и у отправленного;
	// checkedRows 2.
	var rows []json.RawMessage
	if err := json.Unmarshal([]byte(ruleAskRow(t)), &rows); err != nil || len(rows) != 1 {
		t.Fatalf("строка правила: %v", err)
	}
	asked := fullRows(t, `[{"sourceRow":3,"cells":{"sizes":{"value":"","status":"ask"}}}]`)
	repo.files[id].TableRows = repository.JSON(`[` + string(rows[0]) + `,` + asked[1:])
	repo.files[id].RowCount = 2
	if item := markingList(t, client)[0]; item.Rows != 2 || item.Ready != 1 || item.CheckedRows != 2 || item.Waiting != 1 || item.Sent != 1 {
		t.Errorf("клиент, вопрос не из правила, отправлен: %+v", item)
	}
}

// Отправка после разбора замечаний: проверка дала замечание — отправить нельзя (400); клиент принял подсказку (строки
// изменились после проверки, отпечатки другие) и разобрал замечание — отправка проходит: строки из замечаний повторной
// проверки не требуют.
func TestMarkingClientSubmitAfterRemarks(t *testing.T) {
	const notReady = "Отправить можно, когда все строки заполнены и проверка прошла без замечаний"
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", fullRows(t, checkRowsJSON), "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	client := as(repo, 1, repository.RoleClient)
	useSlots(client, repo, &checkSlot{markingSlot: markingSlot{name: "checker"},
		reply: `{"items":[{"id":1,"field":"usage","text":"Босоножки, а сезон — зимняя обувь","suggestion":"летняя обувь"}]}`}, &markingSlot{name: "second"})
	if response := markingSend(client, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"field":"usage"`) {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, path+"/submit", ""); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), notReady) {
		t.Errorf("с неразобранным замечанием: %d %s", response.Code, response.Body.String())
	}
	accepted := strings.ReplaceAll(fullRows(t, checkRowsJSON), `"value":"Повседневная обувь"`, `"value":"Летняя обувь"`)
	if response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+accepted+`,"remarks":[]}`); response.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", response.Code, response.Body.String())
	}
	if item := markingList(t, client)[0]; item.CheckedRows != 0 {
		t.Errorf("строки изменены после проверки — проверенных 0: %+v", item)
	}
	if response := markingSend(client, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 2 {
		t.Errorf("после разбора: %d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
}

// Гонка «отправить ↔ сохранить»: PUT клиента прошёл проверку доступа до отправки, а записывает после — запись клиента
// условна (sent_count = 0), заказ на модерации не меняется: 409. Сохранение импортера этим условием не ограничено.
func TestMarkingClientSaveAfterSubmit(t *testing.T) {
	repo, id := sentOrder(t)
	server := as(repo, 1, repository.RoleClient)
	before := *repo.files[id]
	rows := []marking.Row{}
	if err := json.Unmarshal([]byte(strings.Replace(ruleAskRow(t), `"value":"36-1"`, `"value":"36-2"`, 1)), &rows); err != nil {
		t.Fatal(err)
	}
	_, _, err := server.marking.SaveFile(context.Background(), id, "Sheet1", rows, nil, true)
	var conflict *marking.ConflictError
	if !errors.As(err, &conflict) || conflict.Message != "Заказ на модерации: изменения недоступны" || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("клиент: %v", err)
	}
	if _, _, err := server.marking.SaveFile(context.Background(), id, "Sheet1", rows, nil, false); err != nil || reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("импортер: %v", err)
	}
}

// «Оценить по фото» клиенту закрыта: 403, запросов к модели нет, заказ не тронут.
func TestMarkingClientPhotoKindsForbidden(t *testing.T) {
	noTempLeft(t)
	_, repo := markingServer(repository.RoleClient)
	data := onePhotoBook(t)
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", bytes.NewReader(data), int64(len(data)))
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", ""), key)
	client := as(repo, 1, repository.RoleClient)
	slot := &visionSlot{checkSlot: checkSlot{markingSlot: markingSlot{name: "claude-sonnet-5-6", models: []string{"claude-sonnet-5-6"}}}}
	useSlots(client, repo, slot, &markingSlot{name: "second"})
	response := markingSend(client, http.MethodPost, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/photo-kinds", "")
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"forbidden"`) || slot.photos != 0 {
		t.Errorf("клиент: %d %s, запросов по фото %d", response.Code, response.Body.String(), slot.photos)
	}
}

// Отправить на модерацию может владелец заказа любой роли; после отправки владелец не-клиент правит заказ как обычно,
// импортер-владелец удаляет свой отправленный заказ и меняет лист; повторная отправка — 409. В ответе файла —
// createdBy (id владельца).
func TestMarkingSubmitByOwner(t *testing.T) {
	for _, role := range []string{repository.RoleImporter, repository.RoleModerator, repository.RoleAdmin} {
		_, repo := markingServer(role)
		id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
		path := "/api/marking/files/" + strconv.FormatInt(id, 10)
		owner := withChecker(as(repo, 1, role), repo)
		if response := markingSend(owner, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
			t.Fatalf("%s, проверка: %d %s", role, response.Code, response.Body.String())
		}
		if response := markingSend(owner, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
			t.Errorf("%s, отправка: %d %s, sent %d", role, response.Code, response.Body.String(), repo.files[id].SentCount)
		}
		if response := markingSend(owner, http.MethodPost, path+"/submit", ""); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Заказ уже на модерации") {
			t.Errorf("%s, повторная отправка: %d %s", role, response.Code, response.Body.String())
		}
		if opened := decodeFile(t, markingGet(owner, path), http.StatusOK); !opened.Sent || opened.Owner == nil || *opened.Owner != 1 {
			t.Errorf("%s, файл: sent %v, createdBy %v", role, opened.Sent, opened.Owner)
		}
		if response := markingSend(owner, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
			t.Errorf("%s, PUT после отправки: %d %s", role, response.Code, response.Body.String())
		}
		if role != repository.RoleImporter {
			continue
		}
		// Лист меняет сам владелец: исходника нет — 400 от смены листа, а не 403.
		if response := markingSend(owner, http.MethodPost, path+"/sheet", `{"sheet":"Второй"}`); response.Code != http.StatusBadRequest ||
			!strings.Contains(response.Body.String(), "Исходный файл не сохранён") {
			t.Errorf("импортер-владелец, смена листа: %d %s", response.Code, response.Body.String())
		}
		if response := markingSend(owner, http.MethodDelete, path, ""); !markingDone(response) || len(repo.files) != 0 {
			t.Errorf("импортер-владелец, удаление: %d %s, файлов %d", response.Code, response.Body.String(), len(repo.files))
		}
	}
}

// Чужой заказ: администратор отправляет любой; импортер на чужом неотправленном — 404, на чужом отправленном свободном —
// 403, на взятом им — 409; модератор и другой клиент — 404.
func TestMarkingSubmitOthersOrder(t *testing.T) {
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "") // клиента 1
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	admin := withChecker(as(repo, 2, repository.RoleAdmin), repo)
	if response := markingSend(admin, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	for _, server := range []*Server{as(repo, 3, repository.RoleImporter), as(repo, 4, repository.RoleModerator), as(repo, 5, repository.RoleClient)} {
		if response := markingSend(server, http.MethodPost, path+"/submit", ""); response.Code != http.StatusNotFound || repo.files[id].SentCount != 0 {
			t.Errorf("чужой неотправленный: %d %s", response.Code, response.Body.String())
		}
	}
	if response := markingSend(admin, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
		t.Fatalf("администратор: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(as(repo, 3, repository.RoleImporter), http.MethodPost, path+"/submit", ""); response.Code != http.StatusForbidden ||
		!strings.Contains(response.Body.String(), "Сначала возьмите заказ в работу") {
		t.Errorf("импортер, чужой отправленный свободный: %d %s", response.Code, response.Body.String())
	}
	repo.files[id].AssigneeID = new(int64(3))
	if response := markingSend(as(repo, 3, repository.RoleImporter), http.MethodPost, path+"/submit", ""); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Заказ уже на модерации") {
		t.Errorf("импортер, взятый им отправленный: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(as(repo, 1, repository.RoleClient), http.MethodPost, path+"/submit", ""); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), "Заказ на модерации: изменения недоступны") {
		t.Errorf("клиент-владелец, отправленный: %d %s", response.Code, response.Body.String())
	}
}

// Гонка «отправка ↔ сохранение»: заказ изменился между чтением при отправке и отметкой — 409, заказ не отправлен.
func TestMarkingSubmitRace(t *testing.T) {
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	client := withChecker(as(repo, 1, repository.RoleClient), repo)
	if response := markingSend(client, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	repo.beforeSent = func() { repo.files[id].UpdatedAt = repo.files[id].UpdatedAt.Add(time.Microsecond) }
	response := markingSend(client, http.MethodPost, path+"/submit", "")
	if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "Заказ изменился во время отправки: отправьте ещё раз") ||
		repo.files[id].SentCount != 0 {
		t.Errorf("%d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
	repo.beforeSent = nil
	if response := markingSend(client, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
		t.Errorf("ещё раз: %d %s", response.Code, response.Body.String())
	}
}

// assigneeOrders — заказы для закрепления за импортером (assigneeSetup). Клиента 1: draft — не отправлен, не закреплён;
// free — отправлен, свободен; taken — отправлен, взят импортером 3; returned — возвращён на доработку, закреплён за
// импортером 2; mine — отправлен, взят импортером 2. Собственные неотправленные: other — импортера 3, own — импортера 2,
// moder — модератора 4.
type assigneeOrders struct{ draft, free, taken, returned, mine, other, own, moder int64 }

// assigneeSetup — сотрудники (клиент 1, импортеры 2 «Иван» и 3 с одним email, модератор 4) и заказы assigneeOrders.
func assigneeSetup(t *testing.T) (*markingRepository, assigneeOrders) {
	t.Helper()
	_, repo := markingServer(repository.RoleImporter)
	for id, user := range map[int64]repository.User{1: {Name: "Клиент", Role: repository.RoleClient}, 2: {Name: "Иван", Role: repository.RoleImporter},
		3: {Email: "petr@test", Role: repository.RoleImporter}, 4: {Name: "Модератор", Role: repository.RoleModerator}} {
		user.ID = id
		repo.users[id] = user
	}
	add := func(owner int64, sent bool, assignee *int64) int64 {
		id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
		file := repo.files[id]
		file.CreatedBy, file.AssigneeID = &owner, assignee
		if sent {
			file.SentCount = file.RowCount
		} else if assignee != nil {
			file.ReturnedAt = new(time.Now())
		}
		return id
	}
	var o assigneeOrders
	o.draft, o.free, o.taken = add(1, false, nil), add(1, true, nil), add(1, true, new(int64(3)))
	o.returned, o.mine = add(1, false, new(int64(2))), add(1, true, new(int64(2)))
	o.other, o.own, o.moder = add(3, false, nil), add(2, false, nil), add(4, false, nil)
	return repo, o
}

func markingPath(id int64) string { return "/api/marking/files/" + strconv.FormatInt(id, 10) }

func sameID(a, b *int64) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

// importerWant — импортер заказа и «свободен» в ответе.
type importerWant struct {
	id   *int64
	name string
	free bool
}

// Список: импортер видит свои, закреплённые за ним (и возвращённые), все отправленные (свободные и взятые другими) и
// собственные заказы других импортеров; неотправленный незакреплённый заказ клиента и модератора — нет. Импортер заказа:
// принявший, иначе владелец-импортер; свободен — отправлен, владелец не импортер, никем не взят. Клиенту импортер виден и в
// списке, и в файле, а «свободен» — только в файле; модератор и клиент видят только свои, администратор — все.
func TestMarkingAssigneeList(t *testing.T) {
	repo, o := assigneeSetup(t)
	ivan, petr := new(int64(2)), new(int64(3))
	want := map[int64]importerWant{o.free: {nil, "", true}, o.taken: {petr, "petr@test", false}, o.returned: {ivan, "Иван", false},
		o.mine: {ivan, "Иван", false}, o.other: {petr, "petr@test", false}, o.own: {ivan, "Иван", false}}
	all := []int64{o.draft, o.free, o.taken, o.returned, o.mine, o.other, o.own, o.moder}
	for _, tc := range []struct {
		who    string
		server *Server
		ids    []int64
		blank  bool
	}{
		{"импортер", as(repo, 2, repository.RoleImporter), []int64{o.free, o.taken, o.returned, o.mine, o.other, o.own}, false},
		{"другой импортер", as(repo, 3, repository.RoleImporter), []int64{o.free, o.taken, o.mine, o.other, o.own}, false},
		{"администратор", as(repo, 5, repository.RoleAdmin), all, false},
		{"клиент", as(repo, 1, repository.RoleClient), []int64{o.draft, o.free, o.taken, o.returned, o.mine}, true},
		{"модератор", as(repo, 4, repository.RoleModerator), []int64{o.moder}, false},
	} {
		items := markingList(t, tc.server)
		got := []int64{}
		for _, item := range items {
			got = append(got, item.ID)
			w := want[item.ID]
			if tc.blank {
				w.free = false
			}
			if !sameID(item.ImporterID, w.id) || item.ImporterName != w.name || item.Free != w.free {
				t.Errorf("%s, заказ %d: importerId %v, importerName %q, free %v; ждали %+v", tc.who, item.ID, item.ImporterID, item.ImporterName, item.Free, w)
			}
		}
		if slices.Sort(got); !slices.Equal(got, tc.ids) {
			t.Errorf("%s: заказы %v, ждали %v", tc.who, got, tc.ids)
		}
	}
	// Файл: те же поля — и клиенту (импортёра он выбирает сам; по free у него «Вернуть на правку»).
	importer, client := as(repo, 2, repository.RoleImporter), as(repo, 1, repository.RoleClient)
	for who, tc := range map[string]struct {
		server *Server
		ids    []int64
	}{"импортеру": {importer, []int64{o.free, o.taken, o.returned, o.other}}, "клиенту": {client, []int64{o.free, o.taken, o.returned}}} {
		for _, id := range tc.ids {
			w := want[id]
			if opened := decodeFile(t, markingGet(tc.server, markingPath(id)), http.StatusOK); !sameID(opened.ImporterID, w.id) || opened.ImporterName != w.name || opened.Free != w.free {
				t.Errorf("файл %d %s: %v %q %v; ждали %+v", id, who, opened.ImporterID, opened.ImporterName, opened.Free, w)
			}
		}
	}
}

// Права импортера на чужом заказе: заказ другого импортера и взятый другим — только чтение (403), свободный — только
// чтение (403 «возьмите»), закреплённый за ним, но возвращённый клиенту — только чтение (409), закреплённый за ним
// отправленный — правит, но не удаляет и не меняет лист (403); неотправленный незакреплённый чужой — 404.
func TestMarkingAssigneeAccess(t *testing.T) {
	repo, o := assigneeSetup(t)
	importer := as(repo, 2, repository.RoleImporter)
	const other = "Заказ ведёт другой импортер: только просмотр"
	for _, tc := range []struct {
		name    string
		id      int64
		code    int
		message string
	}{
		{"заказ другого импортера", o.other, http.StatusForbidden, other},
		{"взят другим импортером", o.taken, http.StatusForbidden, other},
		{"свободный", o.free, http.StatusForbidden, "Сначала возьмите заказ в работу"},
		{"закреплён, на доработке у клиента", o.returned, http.StatusConflict, "Заказ на доработке у клиента"},
		{"черновик клиента", o.draft, http.StatusNotFound, "Файл не найден"},
		{"черновик модератора", o.moder, http.StatusNotFound, "Файл не найден"},
	} {
		path := markingPath(tc.id)
		before := *repo.files[tc.id]
		read := http.StatusOK
		if tc.code == http.StatusNotFound {
			read = http.StatusNotFound
		}
		for _, target := range []string{path, path + "/photos"} {
			if response := markingGet(importer, target); response.Code != read {
				t.Errorf("%s, GET %s: %d %s", tc.name, target, response.Code, response.Body.String())
			}
		}
		for _, route := range []struct{ method, target, body string }{
			{http.MethodPut, path, `{"sheet":"Sheet1","rows":` + ruleAskRow(t) + `}`},
			{http.MethodDelete, path, ""},
			{http.MethodPost, path + "/sheet", `{"sheet":"Второй"}`},
			{http.MethodPost, path + "/check", ""},
			{http.MethodPost, path + "/photo-kinds", ""},
			{http.MethodPost, path + "/photo-names", ""},
			{http.MethodPost, path + "/rules", ""},
			{http.MethodPost, path + "/submit", ""},
			{http.MethodPost, path + "/return", ""},
		} {
			if response := markingSend(importer, route.method, route.target, route.body); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) {
				t.Errorf("%s, %s %s: %d %s", tc.name, route.method, route.target, response.Code, response.Body.String())
			}
		}
		if !reflectEqualFile(before, *repo.files[tc.id]) {
			t.Errorf("%s: заказ изменён", tc.name)
		}
	}
	path := markingPath(o.mine)
	if response := markingSend(importer, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Errorf("закреплён, PUT: %d %s", response.Code, response.Body.String())
	}
	for _, route := range []struct{ method, target, body string }{{http.MethodDelete, path, ""}, {http.MethodPost, path + "/sheet", `{"sheet":"Второй"}`}} {
		if response := markingSend(importer, route.method, route.target, route.body); response.Code != http.StatusForbidden ||
			!strings.Contains(response.Body.String(), "Удалить заказ или сменить его лист может только владелец") || len(repo.files) != 8 {
			t.Errorf("закреплён, %s %s: %d %s", route.method, route.target, response.Code, response.Body.String())
		}
	}
}

// Взять в работу: только импортер и только свободный заказ; второй, заказ импортера, уже закреплённый — 409; заказа нет или
// импортеру он не виден (не отправлен, возвращён другому) — 404. Взявший правит заказ.
func TestMarkingTake(t *testing.T) {
	repo, o := assigneeSetup(t)
	ivan, petr := as(repo, 2, repository.RoleImporter), as(repo, 3, repository.RoleImporter)
	take := func(server *Server, id int64) *httptest.ResponseRecorder {
		return markingSend(server, http.MethodPost, markingPath(id)+"/take", "")
	}
	if response := take(ivan, o.free); !markingDone(response) || !sameID(repo.files[o.free].AssigneeID, new(int64(2))) {
		t.Fatalf("взять: %d %s", response.Code, response.Body.String())
	}
	const taken, unseen = "Заказ уже взят или не на модерации", "Файл не найден"
	for _, tc := range []struct {
		name    string
		id      int64
		code    int
		message string
	}{
		{"уже взят", o.free, http.StatusConflict, taken}, {"заказ другого импортера", o.own, http.StatusConflict, taken},
		{"взят другим", o.mine, http.StatusConflict, taken}, {"не отправлен", o.draft, http.StatusNotFound, unseen},
		{"возвращён, закреплён за другим", o.returned, http.StatusNotFound, unseen},
	} {
		before := *repo.files[tc.id]
		if response := take(petr, tc.id); response.Code != tc.code || !strings.Contains(response.Body.String(), tc.message) ||
			!reflectEqualFile(before, *repo.files[tc.id]) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
	}
	if response := take(petr, 99); response.Code != http.StatusNotFound {
		t.Errorf("нет заказа: %d %s", response.Code, response.Body.String())
	}
	repo.files[o.taken].AssigneeID = nil
	for _, role := range []string{repository.RoleClient, repository.RoleModerator, repository.RoleAdmin} {
		if response := take(as(repo, 1, role), o.taken); response.Code != http.StatusForbidden || repo.files[o.taken].AssigneeID != nil {
			t.Errorf("%s: %d %s", role, response.Code, response.Body.String())
		}
	}
	if response := markingSend(ivan, http.MethodPut, markingPath(o.free), `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Errorf("PUT взявшего: %d %s", response.Code, response.Body.String())
	}
	// Код ответа — 204.
	if response := serveHandler(http.MethodPost, "/files/:id/take", markingPath(o.taken)[len("/api/marking"):]+"/take", "", ivan.takeMarkingFile); response.Code != http.StatusNoContent {
		t.Errorf("код: %d %s", response.Code, response.Body.String())
	}
}

const withdrawConflict = "Заказ уже взят в работу или не на модерации"

// Отозвать с модерации: клиент-владелец, пока заказ никто не взял, — 204, sent_count = 0, пометки о возврате нет,
// заказ ни за кем не закреплён; в файле клиенту free было true, стало false. После отзыва импортер заказа не видит (404),
// повторный отзыв — 409, клиент снова правит и отправляет.
func TestMarkingWithdraw(t *testing.T) {
	repo, id := sentOrder(t)
	repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
	path := markingPath(id)
	client, importer := as(repo, 1, repository.RoleClient), as(repo, 2, repository.RoleImporter)
	if opened := decodeFile(t, markingGet(client, path), http.StatusOK); !opened.Free || !opened.Sent || opened.ImporterID != nil {
		t.Errorf("файл до отзыва: free %v, sent %v, importerId %v", opened.Free, opened.Sent, opened.ImporterID)
	}
	if response := markingSend(client, http.MethodPost, path+"/withdraw", ""); !markingDone(response) || repo.files[id].SentCount != 0 ||
		repo.files[id].ReturnedAt != nil || repo.files[id].AssigneeID != nil {
		t.Fatalf("отзыв: %d %s, sent %d, returnedAt %v, assignee %v", response.Code, response.Body.String(), repo.files[id].SentCount,
			repo.files[id].ReturnedAt, repo.files[id].AssigneeID)
	}
	if opened := decodeFile(t, markingGet(client, path), http.StatusOK); opened.Free || opened.Sent || opened.ReturnedAt != nil {
		t.Errorf("файл после отзыва: free %v, sent %v, returnedAt %v", opened.Free, opened.Sent, opened.ReturnedAt)
	}
	if item := markingList(t, client)[0]; item.Sent != 0 || item.ReturnedAt != nil || item.Free {
		t.Errorf("список после отзыва: %+v", item)
	}
	before := *repo.files[id]
	if response := markingSend(importer, http.MethodPost, path+"/take", ""); response.Code != http.StatusNotFound ||
		!strings.Contains(response.Body.String(), "Файл не найден") || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("взять отозванный: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, path+"/withdraw", ""); response.Code != http.StatusConflict ||
		!strings.Contains(response.Body.String(), withdrawConflict) || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("повторный отзыв: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Errorf("PUT клиента после отзыва: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 1 {
		t.Fatalf("повторная отправка: %d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
	if opened := decodeFile(t, markingGet(client, path), http.StatusOK); !opened.Free || !opened.Sent {
		t.Errorf("файл после повторной отправки: free %v, sent %v", opened.Free, opened.Sent)
	}

	// Код ответа — 204 (serveHandler входит сотрудником 1 — владельцем заказа).
	if response := serveHandler(http.MethodPost, "/files/:id/withdraw", path[len("/api/marking"):]+"/withdraw", "", client.withdrawMarkingFile); response.Code != http.StatusNoContent ||
		repo.files[id].SentCount != 0 {
		t.Errorf("код: %d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
}

// Отозвать нельзя: заказ взят импортером или не отправлен — 409; чужой (другой клиент, импортер, в том числе взявший
// его, администратор) и несуществующий — 404. Заказ не меняется.
func TestMarkingWithdrawRefused(t *testing.T) {
	repo, id := sentOrder(t)
	repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
	path := markingPath(id)
	client, importer := as(repo, 1, repository.RoleClient), as(repo, 2, repository.RoleImporter)
	withdraw := func(server *Server, target string) *httptest.ResponseRecorder {
		return markingSend(server, http.MethodPost, target+"/withdraw", "")
	}

	before := *repo.files[id]
	for name, server := range map[string]*Server{"другой клиент": as(repo, 4, repository.RoleClient), "импортер": importer,
		"администратор": as(repo, 5, repository.RoleAdmin), "модератор": as(repo, 3, repository.RoleModerator)} {
		if response := withdraw(server, path); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "Файл не найден") ||
			!reflectEqualFile(before, *repo.files[id]) {
			t.Errorf("%s, свободный: %d %s", name, response.Code, response.Body.String())
		}
	}
	if response := withdraw(client, markingPath(99)); response.Code != http.StatusNotFound {
		t.Errorf("нет заказа: %d %s", response.Code, response.Body.String())
	}

	if response := markingSend(importer, http.MethodPost, path+"/take", ""); !markingDone(response) {
		t.Fatalf("взять: %d %s", response.Code, response.Body.String())
	}
	before = *repo.files[id]
	if response := withdraw(client, path); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), withdrawConflict) ||
		!reflectEqualFile(before, *repo.files[id]) || repo.files[id].SentCount != 1 {
		t.Errorf("взят импортером: %d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
	if opened := decodeFile(t, markingGet(client, path), http.StatusOK); opened.Free {
		t.Error("взятый заказ клиенту free")
	}
	for name, server := range map[string]*Server{"взявший импортер": importer, "администратор": as(repo, 5, repository.RoleAdmin)} {
		if response := withdraw(server, path); response.Code != http.StatusNotFound || !reflectEqualFile(before, *repo.files[id]) {
			t.Errorf("%s, взятый: %d %s", name, response.Code, response.Body.String())
		}
	}

	draft := addFile(t, repo, "черновик.xlsx", ruleAskRow(t), "") // клиента 1, не отправлен
	before = *repo.files[draft]
	if response := withdraw(client, markingPath(draft)); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), withdrawConflict) ||
		!reflectEqualFile(before, *repo.files[draft]) {
		t.Errorf("не отправлен: %d %s", response.Code, response.Body.String())
	}
}

// Снять закрепление: импортер, за которым закреплён (в любом состоянии заказа), — 204 и заказ снова свободен; чужой
// импортер — 403; администратор — любой, без закрепления — тоже 204; нет заказа — 404; клиенту и модератору — 403.
func TestMarkingRelease(t *testing.T) {
	repo, o := assigneeSetup(t)
	ivan, petr, admin := as(repo, 2, repository.RoleImporter), as(repo, 3, repository.RoleImporter), as(repo, 5, repository.RoleAdmin)
	release := func(server *Server, id int64) *httptest.ResponseRecorder {
		return markingSend(server, http.MethodPost, markingPath(id)+"/release", "")
	}
	for name, id := range map[string]int64{"закреплён за другим": o.taken, "свободный": o.free} {
		before := *repo.files[id]
		if response := release(ivan, id); response.Code != http.StatusForbidden || !reflectEqualFile(before, *repo.files[id]) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	if response := release(petr, o.taken); !markingDone(response) || repo.files[o.taken].AssigneeID != nil {
		t.Fatalf("снять своё: %d %s", response.Code, response.Body.String())
	}
	if i := slices.IndexFunc(markingList(t, ivan), func(item repository.MarkingFileSummary) bool { return item.ID == o.taken }); i < 0 ||
		!markingList(t, ivan)[i].Free {
		t.Errorf("снятый заказ не свободен")
	}
	if response := release(ivan, o.returned); !markingDone(response) || repo.files[o.returned].AssigneeID != nil {
		t.Errorf("снять возвращённый: %d %s", response.Code, response.Body.String())
	}
	for name, id := range map[string]int64{"закреплён": o.mine, "без закрепления": o.free} {
		if response := release(admin, id); !markingDone(response) || repo.files[id].AssigneeID != nil {
			t.Errorf("администратор, %s: %d %s", name, response.Code, response.Body.String())
		}
	}
	for _, server := range []*Server{admin, ivan} {
		if response := release(server, 99); response.Code != http.StatusNotFound {
			t.Errorf("нет заказа: %d %s", response.Code, response.Body.String())
		}
	}
	repo.files[o.free].AssigneeID = new(int64(1))
	for _, role := range []string{repository.RoleClient, repository.RoleModerator} {
		if response := release(as(repo, 1, role), o.free); response.Code != http.StatusForbidden || repo.files[o.free].AssigneeID == nil {
			t.Errorf("%s: %d %s", role, response.Code, response.Body.String())
		}
	}
}

// Закрепить за импортером — только администратор, в любом состоянии заказа; не импортер и несуществующий сотрудник —
// 400 (userId); заказ импортера — 400; нет заказа — 404.
func TestMarkingAssign(t *testing.T) {
	repo, o := assigneeSetup(t)
	admin := as(repo, 5, repository.RoleAdmin)
	assign := func(server *Server, id int64, body string) *httptest.ResponseRecorder {
		return markingSend(server, http.MethodPut, markingPath(id)+"/assignee", body)
	}
	if response := assign(admin, o.free, `{"userId":3}`); !markingDone(response) || !sameID(repo.files[o.free].AssigneeID, new(int64(3))) {
		t.Fatalf("закрепить: %d %s", response.Code, response.Body.String())
	}
	for name, id := range map[string]int64{"взят другим": o.taken, "не отправлен": o.draft} {
		if response := assign(admin, id, `{"userId":2}`); !markingDone(response) || !sameID(repo.files[id].AssigneeID, new(int64(2))) {
			t.Errorf("%s: %d %s", name, response.Code, response.Body.String())
		}
	}
	disabled := time.Now()
	repo.users[6] = repository.User{ID: 6, Role: repository.RoleImporter, DisabledAt: &disabled}
	for _, tc := range []struct{ name, body, message string }{
		{"отключённый импортер", `{"userId":6}`, "Сотрудник отключён"},
		{"модератор", `{"userId":4}`, "Закрепить заказ можно только за импортером"},
		{"клиент", `{"userId":1}`, "Закрепить заказ можно только за импортером"},
		{"нет сотрудника", `{"userId":99}`, "Сотрудник не найден"},
		{"без userId", `{}`, "Укажите импортера"},
		{"не JSON", `x`, "Укажите импортера"},
	} {
		before := *repo.files[o.free]
		if response := assign(admin, o.free, tc.body); response.Code != http.StatusBadRequest || errorField(response) != "userId" ||
			!strings.Contains(response.Body.String(), tc.message) || !reflectEqualFile(before, *repo.files[o.free]) {
			t.Errorf("%s: %d %s", tc.name, response.Code, response.Body.String())
		}
	}
	// Свой заказ за автором не закрепить; другому импортёру он передаётся — TestMarkingTransfer.
	if response := assign(admin, o.other, `{"userId":3}`); response.Code != http.StatusBadRequest || errorField(response) != "userId" ||
		!strings.Contains(response.Body.String(), "Свой заказ импортер ведёт сам") || repo.files[o.other].AssigneeID != nil {
		t.Errorf("заказ импортера: %d %s", response.Code, response.Body.String())
	}
	if response := assign(admin, 99, `{"userId":2}`); response.Code != http.StatusNotFound {
		t.Errorf("нет заказа: %d %s", response.Code, response.Body.String())
	}
	for _, server := range []*Server{as(repo, 2, repository.RoleImporter), as(repo, 1, repository.RoleClient), as(repo, 4, repository.RoleModerator)} {
		if response := assign(server, o.mine, `{"userId":3}`); response.Code != http.StatusForbidden || !sameID(repo.files[o.mine].AssigneeID, new(int64(2))) {
			t.Errorf("не администратор: %d %s", response.Code, response.Body.String())
		}
	}
}

// Возврат закреплённого заказа: вернуть может только импортер, который его ведёт (свободный — 403 «возьмите», взятый
// другим — 403), и администратор; закрепление при возврате и повторной отправке сохраняется.
func TestMarkingReturnAssigned(t *testing.T) {
	repo, id := sentOrder(t)
	repo.users[2] = repository.User{ID: 2, Name: "Иван", Role: repository.RoleImporter}
	repo.users[3] = repository.User{ID: 3, Name: "Пётр", Role: repository.RoleImporter}
	path := markingPath(id)
	ivan, petr := as(repo, 2, repository.RoleImporter), as(repo, 3, repository.RoleImporter)
	if response := markingSend(ivan, http.MethodPost, path+"/return", ""); response.Code != http.StatusForbidden ||
		!strings.Contains(response.Body.String(), "Сначала возьмите заказ в работу") || repo.files[id].SentCount != 1 {
		t.Errorf("свободный: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(petr, http.MethodPost, path+"/take", ""); !markingDone(response) {
		t.Fatalf("взять: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(ivan, http.MethodPost, path+"/return", ""); response.Code != http.StatusForbidden ||
		!strings.Contains(response.Body.String(), "Заказ ведёт другой импортер") || repo.files[id].SentCount != 1 {
		t.Errorf("взят другим: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(petr, http.MethodPost, path+"/return", ""); !markingDone(response) || repo.files[id].SentCount != 0 ||
		!sameID(repo.files[id].AssigneeID, new(int64(3))) {
		t.Fatalf("возврат: %d %s, assignee %v", response.Code, response.Body.String(), repo.files[id].AssigneeID)
	}
	if items := markingList(t, ivan); len(items) != 0 {
		t.Errorf("другому импортеру возвращённый не виден: %+v", items)
	}
	if items := markingList(t, petr); len(items) != 1 || !sameID(items[0].ImporterID, new(int64(3))) || items[0].ImporterName != "Пётр" {
		t.Errorf("взявшему возвращённый виден: %+v", items)
	}
	if response := markingSend(as(repo, 1, repository.RoleClient), http.MethodPost, path+"/submit", ""); !markingDone(response) ||
		repo.files[id].SentCount != 1 || !sameID(repo.files[id].AssigneeID, new(int64(3))) {
		t.Fatalf("повторная отправка: %d %s, assignee %v", response.Code, response.Body.String(), repo.files[id].AssigneeID)
	}
	if response := markingSend(petr, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+ruleAskRow(t)+`}`); response.Code != http.StatusOK {
		t.Errorf("PUT после повторной отправки: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(as(repo, 5, repository.RoleAdmin), http.MethodPost, path+"/return", ""); !markingDone(response) ||
		repo.files[id].SentCount != 0 || !sameID(repo.files[id].AssigneeID, new(int64(3))) {
		t.Errorf("администратор: %d %s", response.Code, response.Body.String())
	}
}

// Отправка после проверки только программой (ИИ выключен): правка проверенной строки — PUT отвечает stale: true,
// «файл» — check.stale, отправка — 400 «изменили»; значение вернули — stale: false, отправка проходит.
func TestMarkingSubmitStale(t *testing.T) {
	const changed = "После проверки таблицу изменили: проверьте её ещё раз"
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", fullRows(t, checkRowsJSON), "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	if response := markingSend(server, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK ||
		response.Body.String() != `{"remarks":[],"checked":0,"ai":{"used":[],"error":"ИИ выключен","skipped":1},"stale":false}` {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	encoded, _ := json.Marshal(decodeFile(t, markingGet(server, path), http.StatusOK).Rows)
	table := fullRows(t, string(encoded))
	save := func(rows string) string {
		t.Helper()
		response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+rows+`}`)
		if response.Code != http.StatusOK {
			t.Fatalf("сохранение: %d %s", response.Code, response.Body.String())
		}
		return response.Body.String()
	}
	stale := func() bool {
		t.Helper()
		opened := decodeFile(t, markingGet(server, path), http.StatusOK)
		if opened.Check == nil {
			t.Fatal("проверки в файле нет")
		}
		return opened.Check.Stale
	}
	submit := func() *httptest.ResponseRecorder { return markingSend(server, http.MethodPost, path+"/submit", "") }

	edited := strings.Replace(table, `"37-1, 36-3"`, `"37-2, 36-3"`, 1)
	if edited == table {
		t.Fatal("значение для правки не найдено")
	}
	if body := save(edited); !strings.HasSuffix(body, `,"stale":true}`) {
		t.Errorf("PUT после правки: %s", body)
	}
	if !stale() {
		t.Error("файл после правки: stale false")
	}
	if response := submit(); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), changed) ||
		errorField(response) != "rows" || repo.files[id].SentCount != 0 {
		t.Errorf("отправка после правки: %d %s", response.Code, response.Body.String())
	}

	if body := save(table); !strings.HasSuffix(body, `,"stale":false}`) {
		t.Errorf("PUT после возврата: %s", body)
	}
	if stale() {
		t.Error("файл после возврата: stale true")
	}
	if response := submit(); !markingDone(response) || repo.files[id].SentCount != 2 {
		t.Errorf("отправка: %d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
}

// ИИ включён, но не ответил: проверка засчитана по программе (checked 0, skipped 1) — отправка проходит.
func TestMarkingSubmitAfterAIFailure(t *testing.T) {
	server, repo, slot := checkServer("не знаю")
	id := addFile(t, repo, "заказ.xlsx", fullRows(t, checkRowsJSON), "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	want := `{"remarks":[],"checked":0,"ai":{"used":[],"error":"checker: ИИ-провайдер вернул ответ, который не прошёл проверку","skipped":1},"stale":false}`
	if response := markingSend(server, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK || response.Body.String() != want || slot.calls != 1 {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(server, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 2 {
		t.Errorf("отправка: %d %s", response.Code, response.Body.String())
	}
}

// Проверки, записанные до проверки программой: ИИ упал целиком (check_count 0, skipped нет) — «Сначала проверьте»;
// ИИ проверял (check_count > 0), отпечатков «s…» нет — отправка проходит.
func TestMarkingSubmitOldCheck(t *testing.T) {
	const first = "Сначала проверьте таблицу: нажмите «Проверить»"
	server, repo := markingServer(repository.RoleAdmin)
	now := time.Now()
	submit := func(id int64) *httptest.ResponseRecorder {
		return markingSend(server, http.MethodPost, "/api/marking/files/"+strconv.FormatInt(id, 10)+"/submit", "")
	}
	for _, checkAI := range []string{`{}`, `{"used":[],"error":"first: тайм-аут"}`} {
		id := addFile(t, repo, "заказ.xlsx", fullRows(t, checkRowsJSON), "")
		repo.files[id].CheckedAt, repo.files[id].CheckAI = &now, repository.JSON(checkAI)
		if response := submit(id); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), first) || repo.files[id].SentCount != 0 {
			t.Errorf("ИИ упал, %s: %d %s", checkAI, response.Code, response.Body.String())
		}
	}
	id := addFile(t, repo, "заказ.xlsx", fullRows(t, checkRowsJSON), "")
	file := repo.files[id]
	file.CheckedAt, file.CheckCount, file.CheckAI = &now, 1, repository.JSON(`{"used":["first"],"error":""}`)
	file.CheckedRows = repository.JSON(`{"5":"старый","6":"старый"}`)
	if response := submit(id); !markingDone(response) || file.SentCount != 2 {
		t.Errorf("старая проверка ИИ: %d %s", response.Code, response.Body.String())
	}
}

// Замечание программы без ИИ: клиент принял подсказку (строка была в замечаниях) и разобрал замечание — PUT отвечает
// stale: false, отправка проходит без повторной проверки.
func TestMarkingClientSubmitAfterProgramRemark(t *testing.T) {
	const notReady = "Отправить можно, когда все строки заполнены и проверка прошла без замечаний"
	_, repo := markingServer(repository.RoleClient)
	kids := strings.ReplaceAll(checkRowsJSON, `"gender":{"value":"Женский","status":"ok"}`, `"gender":{"value":"Детский","status":"ok"}`)
	id := addFile(t, repo, "заказ.xlsx", fullRows(t, kids), "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10)
	client := as(repo, 1, repository.RoleClient)
	const remark = `{"remarks":[{"rows":[5,6],"field":"child","text":"Назначение — «Детский», а в поле «Продукция для детей/подростков» стоит «Нет»",` +
		`"suggestion":"Да","byPhoto":false}],"checked":0,"ai":{"used":[],"error":"ИИ выключен","skipped":1},"stale":false}`
	if response := markingSend(client, http.MethodPost, path+"/check", ""); response.Code != http.StatusOK || response.Body.String() != remark {
		t.Fatalf("проверка: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, path+"/submit", ""); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), notReady) {
		t.Errorf("с замечанием: %d %s", response.Code, response.Body.String())
	}
	accepted := fullRows(t, strings.ReplaceAll(kids, `"child":{"value":"Нет","status":"ok"}`, `"child":{"value":"Да","status":"ok"}`))
	if response := markingSend(client, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+accepted+`,"remarks":[]}`); response.Code != http.StatusOK ||
		!strings.HasSuffix(response.Body.String(), `,"stale":false}`) {
		t.Fatalf("PUT: %d %s", response.Code, response.Body.String())
	}
	if response := markingSend(client, http.MethodPost, path+"/submit", ""); !markingDone(response) || repo.files[id].SentCount != 2 {
		t.Errorf("после разбора: %d %s, sent %d", response.Code, response.Body.String(), repo.files[id].SentCount)
	}
}

// «ИИ не проверял» в списке: после проверки без ИИ — у сотрудника true, у клиента для того же заказа — false; после
// проверки с ИИ — false у всех.
func TestMarkingListAISkipped(t *testing.T) {
	_, repo := markingServer(repository.RoleClient)
	id := addFile(t, repo, "заказ.xlsx", ruleAskRow(t), "")
	path := "/api/marking/files/" + strconv.FormatInt(id, 10) + "/check"
	client, admin := as(repo, 1, repository.RoleClient), as(repo, 2, repository.RoleAdmin)
	if items := markingList(t, admin); items[0].AISkipped {
		t.Errorf("до проверки: %+v", items[0])
	}
	if response := markingSend(client, http.MethodPost, path, ""); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"skipped":1`) {
		t.Fatalf("проверка без ИИ: %d %s", response.Code, response.Body.String())
	}
	if items := markingList(t, client); !items[0].Checked || items[0].AISkipped {
		t.Errorf("клиент: %+v", items[0])
	}
	if items := markingList(t, admin); !items[0].Checked || !items[0].AISkipped {
		t.Errorf("администратор: %+v", items[0])
	}
	if response := markingSend(withChecker(client, repo), http.MethodPost, path, ""); response.Code != http.StatusOK {
		t.Fatalf("проверка с ИИ: %d %s", response.Code, response.Body.String())
	}
	if items := markingList(t, admin); items[0].AISkipped {
		t.Errorf("администратор после проверки с ИИ: %+v", items[0])
	}
}

// photoNamesSetup — файл клиента 1 с исходником (фото у строки 2) и строкой кожаных ботинок без наименования; slot —
// Sonnet со зрением, отвечает «Ботинки» на фото 1.
func photoNamesSetup(t *testing.T) (*markingRepository, int64, *visionSlot) {
	t.Helper()
	_, repo := markingServer(repository.RoleClient)
	data := onePhotoBook(t)
	key, err := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", ""), key)
	slot := &visionSlot{checkSlot: checkSlot{markingSlot: markingSlot{name: "claude-sonnet-5-6", models: []string{"claude-sonnet-5-6"}}},
		photoReply: `{"items":[{"photo":1,"name":"Ботинки","sure":true}]}`}
	return repo, id, slot
}

// «Наименования по фото» и «Заполнить по правилу» клиенту закрыты: 403 со своим текстом, модель не спрашивается, заказ
// не тронут. Администратор, импортер и модератор (владельцы) проходят: наименование по фото ставится, правило
// по кнопке отвечает своей ошибкой проверки.
func TestMarkingClientPhotoNamesRulesForbidden(t *testing.T) {
	noTempLeft(t)
	repo, id, slot := photoNamesSetup(t)
	path := markingPath(id)
	client := as(repo, 1, repository.RoleClient)
	useSlots(client, repo, slot, &markingSlot{name: "second"})
	before := *repo.files[id]
	for route, message := range map[string]string{"/photo-names": "Наименования клиенту недоступны", "/rules": "Правило клиенту недоступно"} {
		response := markingSend(client, http.MethodPost, path+route, "")
		if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"forbidden"`) ||
			!strings.Contains(response.Body.String(), message) {
			t.Errorf("клиент %s: %d %s", route, response.Code, response.Body.String())
		}
	}
	if slot.photos != 0 || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("запросов по фото %d, заказ изменён %v", slot.photos, !reflectEqualFile(before, *repo.files[id]))
	}

	for _, role := range []string{repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator} {
		repo, id, slot := photoNamesSetup(t)
		path := markingPath(id)
		owner := as(repo, 1, role)
		useSlots(owner, repo, slot, &markingSlot{name: "second"})
		response := markingSend(owner, http.MethodPost, path+"/rules", "")
		if response.Code != http.StatusBadRequest || errorField(response) != "name" || !strings.Contains(response.Body.String(), "Впишите наименование: пустых строк — 1") {
			t.Errorf("%s, правило без наименований: %d %s", role, response.Code, response.Body.String())
		}
		named := decodeFile(t, markingSend(owner, http.MethodPost, path+"/photo-names", ""), http.StatusOK)
		if got := named.Rows[0].Cells["name"]; got.Value != "Ботинки" || got.Status != marking.StatusAI || got.By != "claude-sonnet-5-6 · фото" || slot.photos != 1 {
			t.Errorf("%s, наименование по фото: %+v, запросов %d", role, got, slot.photos)
		}
		if named.AI == nil || len(named.AI.Used) != 1 || named.AI.Used[0] != "claude-sonnet-5-6" {
			t.Errorf("%s, ai: %+v", role, named.AI)
		}
	}
}

// valenkiRow — строка, в которой правило даёт вопросы (сочетания «Кожа» + kind в правиле нет — КП ВЭД, ТН ВЭД, GPC),
// остальное заполнено; extra — свои ячейки (наименование, ручные правки).
func valenkiRow(t *testing.T, kind, extra string) string {
	t.Helper()
	return fullRows(t, `[{"sourceRow":2,"cells":{"upper":{"value":"Кожа","status":"ok"},"kind":{"value":"`+kind+`","status":"ok"},`+
		`"child":{"value":"Нет","status":"ok"},"gender":{"value":"Женский","status":"ok"},"usage":{"value":"Зимняя обувь","status":"ok"},`+
		`"sizes":{"value":"36-1","status":"ok"},"totalPairs":{"value":"1","status":"ok"},`+siteCellsJSON+extra+`}}]`)
}

// Заказ, где коды выдали, когда наименование для этого ещё не требовалось: строка с кодами закрыта, вписать в неё
// наименование нельзя — «Заполнить по правилу» она не держит; пустое наименование строки без кодов — держит.
func TestMarkingApplyRulesCodedRow(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", stagesRowsJSON(t), "")
	readyForCodes(t, repo, id)
	decodeFile(t, stagesPut(server, id, `{"rows":[5],"stage":"received"}`), http.StatusOK)
	// Как было до правила «коды — только заполненной строке»: ни наименований, ни отметки «Заполнить по правилу».
	repo.files[id].RulesAppliedAt = nil
	setCells(t, repo, id, "name", map[int]string{5: "", 6: "", 7: ""})
	if response := markingSend(server, http.MethodPost, markingPath(id)+"/rules", ""); response.Code != http.StatusBadRequest ||
		!strings.Contains(response.Body.String(), "Впишите наименование: пустых строк — 2") {
		t.Errorf("пустое наименование строк без кодов: %d %s", response.Code, response.Body.String())
	}
	setCells(t, repo, id, "name", map[int]string{6: "Сандалии", 7: "Сандалии"})
	if view := decodeFile(t, markingSend(server, http.MethodPost, markingPath(id)+"/rules", ""), http.StatusOK); !view.RulesApplied || len(repo.codes) != 6 {
		t.Errorf("пустое наименование только в строке с кодами: rulesApplied %v, кодов %d", view.RulesApplied, len(repo.codes))
	}
	// После «Заполнить по правилу» строка без кодов их получает.
	if decodeFile(t, stagesPut(server, id, `{"rows":[6],"stage":"received"}`), http.StatusOK); len(repo.codes) != 10 {
		t.Errorf("выдача после «Заполнить по правилу»: кодов %d", len(repo.codes))
	}
}

// «Заполнить по правилу» через HTTP. Новый файл — без отметки: rulesApplied false, столбцы правила пустые без подписи и
// вопросов, знаки «Нет». До отметки PUT не считает правило: вопросов правила нет в счётчике ask, ручная правка в
// столбце правила остаётся. POST …/rules с пустым наименованием — 400 поля name, отметки нет, файл не тронут;
// с заполненным — 200, rulesApplied true (клиенту — false), правило посчитано и сохранено со счётчиками; повтор — 200. После отметки PUT
// пересчитывает правило. Смена листа снимает отметку.
func TestMarkingApplyRulesButton(t *testing.T) {
	noTempLeft(t)
	server, repo := markingServer(repository.RoleAdmin)
	ruleFields := []string{"document", "producer", "kpved", "tnved", "gpc"}

	created := decodeFile(t, serveMarking(server, true, multipartRequest(t, "заказ.xlsx", twoSheetBook(t), "Sheet1")), http.StatusCreated)
	if created.RulesApplied || repo.files[created.ID].RulesAppliedAt != nil || len(created.Rows) != 1 {
		t.Fatalf("новый файл: rulesApplied %v, отметка %v, строк %d", created.RulesApplied, repo.files[created.ID].RulesAppliedAt, len(created.Rows))
	}
	for _, key := range ruleFields {
		if got := created.Rows[0].Cells[key]; !reflect.DeepEqual(got, marking.Cell{Status: marking.StatusOK}) {
			t.Errorf("новый файл, %s: %+v, ожидалась пустая ok-ячейка", key, got)
		}
	}
	for _, key := range []string{"circulationMark", "conformityMark"} {
		if got := created.Rows[0].Cells[key]; got.Value != "Нет" || got.By != marking.ByRule {
			t.Errorf("новый файл, %s: %+v", key, got)
		}
	}
	path := markingPath(created.ID)
	before := *repo.files[created.ID]
	response := markingSend(server, http.MethodPost, path+"/rules", "")
	if response.Code != http.StatusBadRequest || errorField(response) != "name" || !strings.Contains(response.Body.String(), "Впишите наименование: пустых строк — 1") ||
		!reflectEqualFile(before, *repo.files[created.ID]) {
		t.Errorf("правило без наименования: %d %s", response.Code, response.Body.String())
	}
	// Смена листа снимает отметку.
	rulesApplied(repo, created.ID)
	if opened := decodeFile(t, markingGet(server, path), http.StatusOK); !opened.RulesApplied {
		t.Error("отметка не видна в ответе файла")
	}
	changed := decodeFile(t, markingSend(server, http.MethodPost, path+"/sheet", `{"sheet":"Второй"}`), http.StatusOK)
	if changed.RulesApplied || repo.files[created.ID].RulesAppliedAt != nil || len(changed.Rows) != 2 {
		t.Errorf("после смены листа: rulesApplied %v, отметка %v, строк %d", changed.RulesApplied, repo.files[created.ID].RulesAppliedAt, len(changed.Rows))
	}
	for _, row := range changed.Rows {
		for _, key := range ruleFields {
			if got := row.Cells[key]; !reflect.DeepEqual(got, marking.Cell{Status: marking.StatusOK}) {
				t.Errorf("после смены листа, строка %d, %s: %+v", row.SourceRow, key, got)
			}
		}
	}

	// Файл с вопросами правила и ручным КП ВЭД.
	id := addFile(t, repo, "валенки.xlsx", "[]", "")
	path = markingPath(id)
	kpved := `,"kpved":{"value":"мой код","status":"ok","by":"человек"}`
	human := marking.Cell{Value: "мой код", Status: marking.StatusOK, By: marking.ByHuman}
	if response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+valenkiRow(t, "Валенки", kpved)+`}`); response.Code != http.StatusOK {
		t.Fatalf("PUT до отметки: %d %s", response.Code, response.Body.String())
	}
	if file := repo.files[id]; file.AskCount != 0 || file.ReadyCount != 1 {
		t.Errorf("до отметки: ask %d, ready %d", file.AskCount, file.ReadyCount)
	}
	opened := decodeFile(t, markingGet(server, path), http.StatusOK)
	ruleCellsMatch(t, "до отметки", opened.Rows[0].Cells, map[string]marking.Cell{"kpved": human, "tnved": {Status: marking.StatusOK},
		"gpc": {Status: marking.StatusOK}, "document": {Status: marking.StatusOK}})
	if opened.RulesApplied || opened.Rows[0].Cells["tnved"].Note != "" {
		t.Errorf("до отметки: rulesApplied %v, ТН ВЭД %+v", opened.RulesApplied, opened.Rows[0].Cells["tnved"])
	}
	before = *repo.files[id]
	if response := markingSend(server, http.MethodPost, path+"/rules", ""); response.Code != http.StatusBadRequest || errorField(response) != "name" ||
		repo.files[id].RulesAppliedAt != nil || !reflectEqualFile(before, *repo.files[id]) {
		t.Errorf("правило без наименования: %d %s", response.Code, response.Body.String())
	}

	named := kpved + `,"name":{"value":"Валенки","status":"fixed","by":"человек"}`
	if response := markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+valenkiRow(t, "Валенки", named)+`}`); response.Code != http.StatusOK {
		t.Fatalf("PUT с наименованием: %d %s", response.Code, response.Body.String())
	}
	applied := decodeFile(t, markingSend(server, http.MethodPost, path+"/rules", ""), http.StatusOK)
	if !applied.RulesApplied || repo.files[id].RulesAppliedAt == nil {
		t.Fatalf("после правила: rulesApplied %v, отметка %v", applied.RulesApplied, repo.files[id].RulesAppliedAt)
	}
	if client := decodeFile(t, markingGet(as(repo, 1, repository.RoleClient), path), http.StatusOK); client.RulesApplied {
		t.Error("клиенту пришла отметка правила")
	}
	ask := marking.Cell{Status: marking.StatusAsk}
	ruleCellsMatch(t, "после правила", applied.Rows[0].Cells, map[string]marking.Cell{"kpved": human, "tnved": ask, "gpc": ask,
		"document": {Value: "Декларация ЕАЭС № BY/112 11.01. ТР017 122.01 32853, 10.07.2026 – 13.07.2028", Status: marking.StatusOK, By: marking.ByRule}})
	if note := applied.Rows[0].Cells["tnved"].Note; note != "В правиле нет сочетания «Кожа» + «Валенки»: укажите вручную" {
		t.Errorf("заметка ТН ВЭД %q", note)
	}
	if file := repo.files[id]; file.AskCount != 2 || file.ReadyCount != 0 {
		t.Errorf("после правила: ask %d, ready %d", file.AskCount, file.ReadyCount)
	}
	var stored []marking.Row
	if err := json.Unmarshal(repo.files[id].TableRows, &stored); err != nil || len(stored) != 1 {
		t.Fatalf("в БД: %v %s", err, repo.files[id].TableRows)
	}
	ruleCellsMatch(t, "в БД", stored[0].Cells, map[string]marking.Cell{"kpved": human, "tnved": ask, "gpc": ask})
	if again := decodeFile(t, markingSend(server, http.MethodPost, path+"/rules", ""), http.StatusOK); !again.RulesApplied {
		t.Error("повтор: rulesApplied false")
	}

	// После отметки PUT пересчитывает правило: ботинки вместо валенок — коды по правилу, ручной КП ВЭД остаётся.
	response = markingSend(server, http.MethodPut, path, `{"sheet":"Sheet1","rows":`+valenkiRow(t, "Ботинки", named)+`}`)
	var saved struct {
		Rows []marking.Row `json:"rows"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &saved) != nil || len(saved.Rows) != 1 {
		t.Fatalf("PUT после отметки: %d %s", response.Code, response.Body.String())
	}
	ruleCellsMatch(t, "PUT после отметки", saved.Rows[0].Cells, map[string]marking.Cell{"kpved": human,
		"tnved": {Value: "36: 6403911100", Status: marking.StatusOK, By: marking.ByRule}, "gpc": {Value: "10001076", Status: marking.StatusOK, By: marking.ByRule}})
	if repo.files[id].AskCount != 0 {
		t.Errorf("после PUT: ask %d", repo.files[id].AskCount)
	}
}

// «Скопировать для сайта»: сотруднику в ответе «файл» — реквизиты производителей действующего правила (взрослый и
// детский профиль; одинаковое название — одна запись, пустое — не попадает), только после «Заполнить по правилу».
// Клиент producers не получает ни до, ни после.
func TestMarkingFileProducers(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	var rules marking.Rules
	if response := markingGet(server, "/api/marking/rules"); response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &rules) != nil {
		t.Fatalf("GET правила: %d %s", response.Code, response.Body.String())
	}
	saveProducers := func(adult, child marking.RuleProducer) {
		t.Helper()
		rules.Adult.Producer, rules.Child.Producer = adult, child
		body, _ := json.Marshal(rules)
		if response := markingSend(server, http.MethodPut, "/api/marking/rules", string(body)); response.Code != http.StatusOK {
			t.Fatalf("PUT правила: %d %s", response.Code, response.Body.String())
		}
	}
	// producersIn — producers ответа «файл» и есть ли ключ вообще.
	producersIn := func(response *httptest.ResponseRecorder) ([]marking.RuleProducer, bool) {
		t.Helper()
		decodeFile(t, response, http.StatusOK)
		var body struct {
			Producers []marking.RuleProducer `json:"producers"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Producers, slices.Contains(jsonKeys(t, response.Body.Bytes()), "producers")
	}
	adult := marking.RuleProducer{Name: "Wenzhou Shoes Co., Ltd", Address: "Китай, Вэньчжоу, ул. Обувная, 1", TaxID: "923303027519"}
	child := marking.RuleProducer{Name: "Taizhou Kids Shoes Co., Ltd", Address: "Китай, Тайчжоу", TaxID: "91331081224"}
	saveProducers(adult, child)

	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", `,"name":{"value":"Ботинки","status":"fixed","by":"человек"}`), "")
	path := markingPath(id)
	client := as(repo, 1, repository.RoleClient)
	staff := []string{repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator}
	for _, role := range append(staff, repository.RoleClient) {
		if got, ok := producersIn(markingGet(as(repo, 1, role), path)); ok {
			t.Errorf("до правила, %s: producers %+v", role, got)
		}
	}

	if got, _ := producersIn(markingSend(server, http.MethodPost, path+"/rules", "")); !reflect.DeepEqual(got, []marking.RuleProducer{adult, child}) {
		t.Errorf("ответ «Заполнить по правилу»: producers %+v", got)
	}
	for _, role := range staff {
		if got, _ := producersIn(markingGet(as(repo, 1, role), path)); !reflect.DeepEqual(got, []marking.RuleProducer{adult, child}) {
			t.Errorf("после правила, %s: producers %+v", role, got)
		}
	}
	if got, ok := producersIn(markingGet(client, path)); ok {
		t.Errorf("после правила, клиент: producers %+v", got)
	}

	// Одинаковое название у детского профиля — одна запись (взрослого).
	saveProducers(adult, marking.RuleProducer{Name: adult.Name, Address: "другой адрес", TaxID: "000"})
	if got, _ := producersIn(markingGet(server, path)); !reflect.DeepEqual(got, []marking.RuleProducer{adult}) {
		t.Errorf("одинаковые названия: producers %+v", got)
	}
	// Пустое название (адрес и номер есть) — профиль не попадает.
	saveProducers(marking.RuleProducer{Address: "без названия", TaxID: "111"}, child)
	if got, _ := producersIn(markingGet(server, path)); !reflect.DeepEqual(got, []marking.RuleProducer{child}) {
		t.Errorf("пустое название взрослого: producers %+v", got)
	}
	// Оба пустые — ключа нет.
	saveProducers(marking.RuleProducer{}, marking.RuleProducer{TaxID: "222"})
	if got, ok := producersIn(markingGet(server, path)); ok {
		t.Errorf("оба без названия: producers %+v", got)
	}
	if got, ok := producersIn(markingGet(client, path)); ok {
		t.Errorf("клиент: producers %+v", got)
	}
}

// Значения правила (rule) — сотруднику и до, и после «Заполнить по правилу»; клиенту, поставщику и логисту ключа нет.
func TestMarkingFileRuleValues(t *testing.T) {
	server, repo := markingServer(repository.RoleAdmin)
	id := addFile(t, repo, "заказ.xlsx", leatherBootsRow(t, "Женский", "36-1, 38-1", `,"name":{"value":"Ботинки","status":"fixed","by":"человек"}`), "")
	path := markingPath(id)
	ruleIn := func(response *httptest.ResponseRecorder) *marking.RuleValues {
		t.Helper()
		if response.Code != http.StatusOK {
			t.Fatalf("%d %s", response.Code, response.Body.String())
		}
		var body struct {
			Rule *marking.RuleValues `json:"rule"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Rule
	}
	check := func(when string) {
		t.Helper()
		for _, role := range []string{repository.RoleAdmin, repository.RoleImporter, repository.RoleModerator} {
			rule := ruleIn(markingGet(as(repo, 1, role), path))
			if rule == nil || len(rule.Groups) == 0 || rule.Groups[0].KPVED != "15.20.13" {
				t.Fatalf("%s, %s: rule %+v", when, role, rule)
			}
			// Документ — готовым текстом, как в ячейке правила; у детской обуви во встроенном правиле его нет.
			if !strings.HasPrefix(rule.Adult.Document, "Декларация ЕАЭС") || !strings.HasSuffix(rule.Adult.Document, ", 10.07.2026 – 13.07.2028") ||
				rule.Adult.Producer == "" || rule.Child.Document != "" || rule.Child.Producer == "" {
				t.Errorf("%s, %s: профили %+v %+v", when, role, rule.Adult, rule.Child)
			}
		}
		for _, role := range []string{repository.RoleClient, repository.RoleSupplier} {
			if rule := ruleIn(markingGet(as(repo, 1, role), path)); rule != nil {
				t.Errorf("%s, %s: rule %+v", when, role, rule)
			}
		}
	}
	check("до правила")
	if ruleIn(markingSend(server, http.MethodPost, path+"/rules", "")) == nil {
		t.Error("ответ «Заполнить по правилу»: rule нет")
	}
	check("после правила")
}
