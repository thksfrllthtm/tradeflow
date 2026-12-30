package marking

// Этап 3 заказа: статусы строк (на обработке, получено, отклонено) и коды маркировки. Коды пока выдуманные — имитация
// кода маркировки обуви, настоящей выдачи с m-ark.asia нет.

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/xuri/excelize/v2"
)

const (
	maxRowMarks     = 10000  // кодов на строку
	maxRequestMarks = 200000 // кодов за один запрос SetStages
	maxStageNote    = 500    // знаков в причине отклонения
	// serialAlphabet — знаки серийного номера кода маркировки.
	serialAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!\"%&'()*+,-./_:;=<>?"
)

// SetStages — статус stage ("" — снять) строкам заказа с номерами rows (повторы схлопываются) или при all — всем, кроме
// отклонённых и уже получивших коды (all — только для received). received — выдача кодов: у строки — «Итого пар» кодов (при all
// строка без него пропускается, при rows — ошибка проверки; так же — незаполненная строка (codesBlock): с кодами строка
// закрыта, дозаполнить её уже не выйдет; без отметки «Заполнить по правилу» коды не выдаются никому — ошибка проверки),
// уже получившая коды пропускается; rejected — с причиной
// note; любой другой статус у получившей коды строки удаляет её коды, а строке с отметкой «Коды нанесены» (Applied) не ставится
// никем — ConflictError (коды уже на товаре; отметку снимает владелец кодов), у отправленной строки —
// repository.ErrMarkingCodesShipped. Новые коды — без отметки. Строка, получающая коды впервые, получает и номер
// коробки (BoxNo, по порядку строк таблицы); номер потом не меняется и не снимается. Заказ клиента, ещё не отправленный на модерацию, —
// ConflictError; изменился между чтением и записью — ConflictError. Замечания, проверку и отправку не трогает. Маркировки
// клиенту открываются сами, когда у каждой строки есть маркировка или отказ и хоть одна маркировка, и закрываются, только когда
// маркировок не осталось (repository.SaveMarkingStages); до открытия полученные строки он видит «на обработке», без кодов.
// Строка на правке у владельца (EditOpen) статус не меняет: в rows — ошибка проверки, при all пропускается. Новый статус
// снимает просьбу о правке и отказ в ней (Edit, EditNote).
func (s *Service) SetStages(ctx context.Context, id int64, rows []int, all bool, stage, note string) (*FileView, error) {
	if !slices.Contains([]string{"", StageProcessing, StageReceived, StageRejected}, stage) {
		return nil, &service.ValidationError{Field: "stage", Message: "Неизвестный статус строки"}
	}
	if all && stage != StageReceived {
		return nil, &service.ValidationError{Field: "all", Message: "Всем строкам сразу можно только выдать коды"}
	}
	if !all && len(rows) == 0 {
		return nil, &service.ValidationError{Field: "rows", Message: "Выберите строки"}
	}
	note = strings.TrimSpace(note)
	switch {
	case stage != StageRejected:
		note = ""
	case note == "":
		return nil, &service.ValidationError{Field: "note", Message: "Укажите причину отклонения"}
	case utf8.RuneCountInString(note) > maxStageNote:
		return nil, &service.ValidationError{Field: "note", Message: fmt.Sprintf("Причина длиннее %d знаков", maxStageNote)}
	}
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if repository.OrderAuthorRole(file.CreatedByRole) && file.SentCount == 0 {
		return nil, &ConflictError{Message: "Заказ не отправлен на модерацию"}
	}
	table, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	var targets []int // индексы строк table
	if all {
		for i, row := range table {
			if row.Stage != StageRejected && row.Stage != StageReceived && row.Edit != EditOpen {
				targets = append(targets, i)
			}
		}
	} else {
		index := make(map[int]int, len(table))
		for i, row := range table {
			index[row.SourceRow] = i
		}
		seen := make(map[int]bool, len(rows))
		for _, n := range rows {
			i, ok := index[n]
			if !ok {
				return nil, &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Строки %d нет в таблице", n)}
			}
			if table[i].Edit == EditOpen {
				return nil, &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Строка %d файла на правке у владельца заказа: дождитесь, пока он отправит её на модерацию", n)}
			}
			if !seen[n] {
				seen[n] = true
				targets = append(targets, i)
			}
		}
	}
	if stage != StageReceived {
		var applied, numbers []int // номера строк файла и порядковые, как на странице заказа
		for _, i := range targets {
			if table[i].Applied {
				applied, numbers = append(applied, table[i].SourceRow), append(numbers, i+1)
			}
		}
		if len(applied) > 0 {
			// Отправленные — первой причиной: их отметку уже не снять.
			shipped, err := s.files.MarkingRowsShipped(ctx, id, applied)
			switch {
			case err != nil:
				return nil, err
			case shipped:
				return nil, repository.ErrMarkingCodesShipped
			}
			return nil, appliedRowsError(numbers)
		}
	}
	// ruled — те же строки с ячейками правила, как их видит сотрудник: вопросы перед выдачей кодов ищутся в них (в базе
	// столбцы правила — на момент последнего сохранения). Сохраняется по-прежнему table. remarked — строки с
	// неразобранным замечанием проверки.
	var ruled []Row
	var fields []Field
	remarked := map[int]bool{}
	if stage == StageReceived {
		if ruled, err = fileRows(file); err != nil {
			return nil, err
		}
		if err := s.applyRules(ctx, ruled, file.RulesAppliedAt != nil); err != nil {
			return nil, err
		}
		fields = Fields()
		var remarks []Remark
		if err := json.Unmarshal(file.Remarks, &remarks); err != nil {
			return nil, err
		}
		for _, remark := range remarks {
			for _, row := range remark.Rows {
				remarked[row] = true
			}
		}
	}
	// removed — строки, чьи прежние коды удаляются: снятые с «получено» и получающие коды сейчас (остатков под тем же
	// номером быть не должно: строку с кодами из таблицы не удалить — saveFile).
	var removed []int
	var codes []repository.MarkingCode
	var boxless []int // индексы строк table, получающих коды без номера коробки
	issued := map[string]bool{}
	rejected := 0 // строк, отклонённых сейчас: у отклонённых раньше сменилась только причина
	given := 0    // строк, получивших коды сейчас
	revoked := 0  // строк, коды которых стёрты сейчас
	var written []repository.MarkingWriteoff
	for _, i := range targets {
		row := &table[i]
		if stage != StageReceived {
			if stage == StageRejected && row.Stage != StageRejected {
				rejected++
			}
			if row.Stage == StageReceived {
				revoked++
			}
			if row.Marks > 0 {
				event, err := rowWriteoff(ctx, id, table, i, repository.MarkingWriteoffStage)
				if err != nil {
					return nil, err
				}
				written = append(written, event)
			}
			removed = append(removed, row.SourceRow)
			row.Stage, row.StageNote, row.Marks, row.Applied = stage, note, 0, false
			row.Edit, row.EditNote = "", ""
			continue
		}
		if row.Stage == StageReceived {
			continue
		}
		// Столбцы правила ещё пустые: вопросы в них появились бы уже в закрытой строке.
		if file.RulesAppliedAt == nil {
			return nil, &service.ValidationError{Field: "rows", Message: "Сначала нажмите «Заполнить по правилу»: без столбцов правила коды не выдаются"}
		}
		n, reason := codesBlock(ruled[i], fields, remarked[row.SourceRow])
		if reason != "" {
			if all {
				continue
			}
			return nil, &service.ValidationError{Field: "rows", Message: fmt.Sprintf("В строке %d файла %s", row.SourceRow, reason)}
		}
		switch {
		case n > maxRowMarks:
			return nil, &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Слишком много пар в строке %d", row.SourceRow)}
		case len(codes)+n > maxRequestMarks:
			return nil, &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Слишком много кодов за раз: больше %d", maxRequestMarks)}
		}
		gtin, err := markingGTIN()
		if err != nil {
			return nil, err
		}
		for added := 0; added < n; {
			code, err := markingCode(gtin)
			if err != nil {
				return nil, err
			}
			if !issued[code] {
				issued[code] = true
				codes = append(codes, repository.MarkingCode{FileID: id, SourceRow: row.SourceRow, Code: code})
				added++
			}
		}
		removed = append(removed, row.SourceRow)
		row.Stage, row.StageNote, row.Marks, row.Applied = StageReceived, "", n, false
		given++
		row.Edit, row.EditNote = "", ""
		if row.BoxNo == 0 {
			boxless = append(boxless, i)
		}
	}
	if all && len(codes) == 0 {
		return nil, &service.ValidationError{Field: "rows", Message: "Нет строк для выдачи кодов: проверьте вопросы, обязательные поля и замечания в строках"}
	}
	if len(boxless) > 0 {
		numbers, err := s.files.NextMarkingBoxNumbers(ctx, len(boxless))
		if err != nil {
			return nil, err
		}
		if len(numbers) != len(boxless) {
			return nil, fmt.Errorf("marking box numbers: %d of %d", len(numbers), len(boxless))
		}
		slices.Sort(boxless)
		for k, i := range boxless {
			table[i].BoxNo = numbers[k]
		}
	}
	updatedAt := file.UpdatedAt
	if err := setRows(&file, table); err != nil {
		return nil, err
	}
	err = s.files.SaveMarkingStages(ctx, &file, updatedAt, removed, codes, written...)
	if errors.Is(err, repository.ErrMarkingChanged) {
		return nil, &ConflictError{Message: "Таблица изменилась, повторите"}
	}
	if err != nil {
		return nil, err
	}
	if rejected > 0 {
		n := ownerNotice(NoticeRowsRejected, fmt.Sprintf("Отклонены строки: %d", rejected), file)
		n.Detail = file.Name + " · " + note
		s.notifyOwner(ctx, n, file)
	}
	s.notifyRevoked(ctx, file, revoked)
	s.notifyMarksReady(ctx, file)
	s.notifyMoreMarks(ctx, file, given)
	return s.File(ctx, id)
}

// rowWriteoff — списание кодов строки table[i] заказа id по причине reason (repository.MarkingWriteoff…): строка — какой она
// стоит в table, поэтому до её изменения. Правку строки просил её владелец (EditAsked) — платит клиент, что бы сотрудник ни
// сделал в ответ: разрешил её или сам сменил статус; иначе — компания.
func rowWriteoff(ctx context.Context, id int64, table []Row, i int, reason string) (repository.MarkingWriteoff, error) {
	before, err := json.Marshal(table[i])
	return repository.MarkingWriteoff{FileID: id, SourceRow: new(table[i].SourceRow), RowNo: new(i + 1), RowBefore: before, Reason: reason,
		ByID: actorOf(ctx), Ours: table[i].Edit != EditAsked}, err
}

// appliedRowsError — ответ 409 на снятие кодов у строк rows (порядковые номера, как на странице заказа) с отметкой «Коды нанесены».
func appliedRowsError(rows []int) error {
	if len(rows) == 1 {
		return &ConflictError{Message: fmt.Sprintf("Строка %d отмечена «Коды нанесены»: сначала отметку нужно снять", rows[0])}
	}
	slices.Sort(rows)
	const shown = 10 // номеров в тексте
	names := make([]string, 0, shown)
	for _, row := range rows[:min(shown, len(rows))] {
		names = append(names, strconv.Itoa(row))
	}
	list := strings.Join(names, ", ")
	if len(rows) > shown {
		list += fmt.Sprintf(" и ещё %d", len(rows)-shown)
	}
	return &ConflictError{Message: "Строки " + list + " отмечены «Коды нанесены»: сначала отметку нужно снять"}
}

// codesBlock — сколько кодов выдать строке («Итого пар») или почему их не выдать (reason): вопрос в ячейке, пустое
// «Наименование» или обязательное поле сайта (requiredFields; первое по порядку полей fields), «Итого пар» не число от 1,
// неразобранное замечание проверки (remarked). С кодами строка закрыта (saveFile): ответить, вписать и принять
// подсказку после выдачи уже не выйдет. Тех же шагов требует кнопка выдачи в шапке заказа. row — с ячейками правила
// (applyRules).
func codesBlock(row Row, fields []Field, remarked bool) (pairs int, reason string) {
	for _, field := range fields {
		if row.Cells[field.Key].Status == StatusAsk {
			return 0, "есть вопрос в поле «" + field.Title + "»: сначала ответьте на него"
		}
	}
	for _, field := range fields {
		// «Итого пар» — ниже: пустое и нечисловое — одна причина.
		needed := field.Key == nameField || field.Key != "totalPairs" && slices.Contains(requiredFields, field.Key)
		if needed && strings.TrimSpace(row.Cells[field.Key].Value) == "" {
			return 0, "не заполнено поле «" + field.Title + "»: сначала заполните его"
		}
	}
	// Как проверка программой: «1 200», «12,00» читаются.
	n, ok := parseCount(row.Cells["totalPairs"].Value)
	switch {
	case !ok || n < 1:
		return 0, "в поле «Итого пар» нужно число от 1"
	case remarked:
		return 0, "есть неразобранное замечание проверки: сначала разберите его"
	}
	return n, ""
}

// MarkCodes — коды строки sourceRow заказа по порядку выдачи; нет кодов или клиенту (client) они не открыты —
// пустой список, нет заказа — repository.ErrNotFound (администратору requireMarkingFile его не проверяет). holderID > 0 —
// только коды, с которыми работает логист или импортёр holderID (heldCodes), таких нет — ErrRowNotFound.
func (s *Service) MarkCodes(ctx context.Context, id int64, sourceRow int, client bool, holderID int64) ([]string, error) {
	// Коды — до доступа: выданные между двумя чтениями в уже закрытый заказ клиенту не попадут.
	codes, err := s.files.MarkingCodes(ctx, id, sourceRow)
	if err != nil {
		return nil, err
	}
	if holderID > 0 {
		own, err := s.heldCodes(ctx, id, []int{sourceRow}, holderID)
		if err != nil {
			return nil, err
		}
		codes = own[sourceRow]
	}
	state, err := s.files.MarkingFileCheckState(ctx, id)
	if err != nil {
		return nil, err
	}
	if client && state.MarksOpenedAt == nil {
		return []string{}, nil
	}
	return codes, nil
}

// ErrRowNotFound — с кодами строки заказа логист или импортёр не работает: для него её нет.
var ErrRowNotFound = errors.New("Строка не найдена")

// heldCodes — коды строк rows заказа id, с которыми сейчас работает логист или импортёр holderID
// (repository.MarkingRowsCodes): логист — пока их не принял импортёр, импортёр, который заказ не ведёт, — из накладных ему. Хоть у
// одной строки таких кодов нет — ErrRowNotFound.
func (s *Service) heldCodes(ctx context.Context, id int64, rows []int, holderID int64) (map[int][]string, error) {
	own, err := s.files.MarkingRowsCodes(ctx, id, rows, holderID)
	if err != nil {
		return nil, err
	}
	if slices.ContainsFunc(rows, func(row int) bool { return len(own[row]) == 0 }) {
		return nil, ErrRowNotFound
	}
	return own, nil
}

// SetApplied — владелец кодов userID (MarkingFile.HolderID: клиент или поставщик, создавший заказ, у заказа сотрудника — его
// клиент; за клиента без входа — сотрудник с правом ActingClient) отмечает (applied) или снимает «Коды нанесены» у строк sourceRows своего заказа id, всё
// или ничего, одной условной записью (повторы номеров схлопываются). Заказа нет или он чужой — repository.ErrNotFound;
// строк нет в запросе, больше maxShipmentItems или какой-то нет в таблице — ошибка проверки; у строки нет кодов или
// маркировки ему не открыты — ConflictError; снять отметку, когда коды строки уже в передаче логистике, — ConflictError;
// заказ изменился между чтением и записью — ConflictError. Строку называет номер, когда строк в запросе больше одной.
// Отметки уже такие — файл без записи. Маркировки не закрывает (SaveMarkingStages без removed и codes). Идёт под замком
// отправок владельца (lockClient): снятие не разминётся с идущей отправкой строки.
// ponytail: замок — в памяти одного экземпляра; при двух экземплярах снятие и отправка той же строки в одно мгновение
// могут разминуться (строка уйдёт без отметки) — условие на отметку внутри транзакции отправки, если это станет заметно.
func (s *Service) SetApplied(ctx context.Context, id, userID int64, sourceRows []int, applied bool) (*FileView, error) {
	rows := slices.Compact(slices.Sorted(slices.Values(sourceRows)))
	switch {
	case len(rows) == 0:
		return nil, &service.ValidationError{Field: "rows", Message: "Выберите строки"}
	case len(rows) > maxShipmentItems:
		return nil, &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Слишком много строк за раз: больше %d", maxShipmentItems)}
	}
	// rowText — «строки» или «строки N» (в запросе больше одной строки).
	rowText := func(sourceRow int) string {
		if len(rows) > 1 {
			return fmt.Sprintf("строки %d", sourceRow)
		}
		return "строки"
	}
	unlock, err := s.lockClient(ctx, userID)
	if err != nil {
		return nil, err
	}
	defer unlock()
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if file.HolderID == nil || *file.HolderID != userID {
		return nil, repository.ErrNotFound
	}
	table, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	index := make(map[int]int, len(table))
	for i, row := range table {
		index[row.SourceRow] = i
	}
	var changed []int
	for _, sourceRow := range rows {
		i, ok := index[sourceRow]
		switch {
		case !ok:
			return nil, &service.ValidationError{Field: "row", Message: fmt.Sprintf("Строки %d нет в таблице", sourceRow)}
		case table[i].Stage != StageReceived || file.MarksOpenedAt == nil:
			return nil, &ConflictError{Message: "Коды " + rowText(sourceRow) + " ещё не получены"}
		case table[i].Applied != applied:
			changed = append(changed, sourceRow)
		}
	}
	if len(changed) == 0 {
		return s.File(ctx, id)
	}
	if !applied {
		shipped, err := s.files.MarkingRowsShipped(ctx, id, changed)
		if err != nil {
			return nil, err
		}
		if shipped {
			// Какая именно — по строке, только когда отказ уже ясен.
			for _, sourceRow := range changed {
				if shipped, err = s.files.MarkingRowsShipped(ctx, id, []int{sourceRow}); err != nil || shipped {
					if err != nil {
						return nil, err
					}
					return nil, &ConflictError{Message: "Коды " + rowText(sourceRow) + " уже отправлены: отметку не снять"}
				}
			}
			return nil, &ConflictError{Message: "Таблица изменилась, повторите"} // отправленное между двумя чтениями ушло
		}
	}
	for _, sourceRow := range changed {
		row := &table[index[sourceRow]]
		row.Applied, row.AppliedAt = applied, new(time.Now()) // снятой отметке время обнулит setRows
	}
	updatedAt := file.UpdatedAt
	if err := setRows(&file, table); err != nil {
		return nil, err
	}
	err = s.files.SaveMarkingStages(ctx, &file, updatedAt, nil, nil)
	if errors.Is(err, repository.ErrMarkingChanged) {
		return nil, &ConflictError{Message: "Таблица изменилась, повторите"}
	}
	if err != nil {
		return nil, err
	}
	return s.File(ctx, id)
}

// rowBox — код коробки строки: номер коробки строки и число её коробок из трёх цифр (15271-002); нет номера или
// коробок — пусто.
func rowBox(row Row) string {
	if boxes, ok := parseCount(row.Cells["boxes"].Value); ok && boxes > 0 && row.BoxNo > 0 {
		return fmt.Sprintf("%d-%03d", row.BoxNo, boxes)
	}
	return ""
}

// RowCodesXLSX — коды строки sourceRow заказа id файлом Excel (codesXLSX) и его имя: «<артикул>.xlsx» (codesFileName), без
// артикула — «<код коробки>.xlsx», без кода
// коробки (rowBox) — «строка-<sourceRow>.xlsx». Нет кодов или клиенту (client) маркировки не открыты — nil; нет заказа —
// repository.ErrNotFound. holderID > 0 — только коды, с которыми он работает (heldCodes, cargoLines).
func (s *Service) RowCodesXLSX(ctx context.Context, id int64, sourceRow int, client bool, holderID int64) ([]byte, string, error) {
	// Коды — до заказа, как в MarkCodes: выданные между двумя чтениями в уже закрытый заказ клиенту не попадут.
	codes, err := s.files.MarkingCodes(ctx, id, sourceRow)
	if err != nil {
		return nil, "", err
	}
	var own map[int][]string
	if holderID > 0 {
		if own, err = s.heldCodes(ctx, id, []int{sourceRow}, holderID); err != nil {
			return nil, "", err
		}
	}
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, "", err
	}
	if len(codes) == 0 || client && file.MarksOpenedAt == nil {
		return nil, "", nil
	}
	rows, err := rowsBySource(file)
	if err != nil {
		return nil, "", err
	}
	row := rows[sourceRow]
	box, name := rowBox(row), fmt.Sprintf("строка-%d.xlsx", sourceRow)
	if box != "" {
		name = box + ".xlsx"
	}
	lines := codesLines(row, codes)
	if holderID > 0 {
		lines = cargoLines(lines, own[sourceRow])
	}
	body, err := codesXLSX(lines)
	return body, codesFileName([]Row{row}, name), err
}

// cargoLines — из строк файла кодов (codesLines по всем кодам строки: номера коробок — как на этикетках, даже если
// строка ушла разным логистам или импортёрам) только с кодами own, как накладная ShipmentWaybillXLSX.
func cargoLines(lines [][]string, own []string) [][]string {
	set := make(map[string]bool, len(own))
	for _, code := range own {
		set[code] = true
	}
	return slices.DeleteFunc(lines, func(line []string) bool { return !set[line[2]] })
}

// codesFileName — имя файла кодов по артикулам строк rows (без повторов, в их порядке): до трёх — через запятую
// («A1, B2.xlsx»), больше — первые три и «и ещё N»; артикулов нет — fallback. Символы, недопустимые в имени файла
// (и кавычки — имя идёт в заголовок Content-Disposition), — «_».
func codesFileName(rows []Row, fallback string) string {
	var articles []string
	for _, row := range rows {
		if article := fileNamePart(row.Cells["article"].Value); article != "" && !slices.Contains(articles, article) {
			articles = append(articles, article)
		}
	}
	if len(articles) == 0 {
		return fallback
	}
	name := strings.Join(articles[:min(3, len(articles))], ", ")
	if len(articles) > 3 {
		name += fmt.Sprintf(" и ещё %d", len(articles)-3)
	}
	return name + ".xlsx"
}

// fileNamePart — текст для имени файла: недопустимые в Windows символы и управляющие — «_», пробелы и точки по краям
// убраны, не длиннее 60 символов.
func fileNamePart(text string) string {
	text = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`\/:*?"<>|`, r) {
			return '_'
		}
		return r
	}, strings.Join(strings.Fields(text), " "))
	if runes := []rune(text); len(runes) > 60 {
		text = string(runes[:60])
	}
	return strings.Trim(text, " .")
}

// RowsCodesXLSX — коды строк sourceRows заказа id одним файлом Excel (codesXLSX): строки в порядке таблицы заказа, коды
// каждой — в порядке выдачи, строки без кодов пропускаются; имя — по артикулам (codesFileName), без них — «коды-<id>.xlsx». Строк в запросе нет или больше
// maxShipmentItems — ошибка проверки; кодов нет ни у одной или клиенту (client) маркировки не открыты — nil; нет заказа —
// repository.ErrNotFound. holderID > 0 — только коды, с которыми он работает (heldCodes, cargoLines): нет их хоть у одной
// строки — ErrRowNotFound.
func (s *Service) RowsCodesXLSX(ctx context.Context, id int64, sourceRows []int, client bool, holderID int64) ([]byte, string, error) {
	rows := slices.Compact(slices.Sorted(slices.Values(sourceRows)))
	switch {
	case len(rows) == 0:
		return nil, "", &service.ValidationError{Field: "rows", Message: "Выберите строки"}
	case len(rows) > maxShipmentItems:
		return nil, "", &service.ValidationError{Field: "rows", Message: fmt.Sprintf("Слишком много строк за раз: больше %d", maxShipmentItems)}
	}
	// Коды — до заказа, как в MarkCodes.
	codes, err := s.files.MarkingRowsCodes(ctx, id, rows, 0)
	if err != nil {
		return nil, "", err
	}
	var own map[int][]string
	if holderID > 0 {
		if own, err = s.heldCodes(ctx, id, rows, holderID); err != nil {
			return nil, "", err
		}
	}
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, "", err
	}
	if len(codes) == 0 || client && file.MarksOpenedAt == nil {
		return nil, "", nil
	}
	table, err := fileRows(file)
	if err != nil {
		return nil, "", err
	}
	var lines [][]string
	var coded []Row
	for _, row := range table {
		rowLines := codesLines(row, codes[row.SourceRow])
		if holderID > 0 {
			rowLines = cargoLines(rowLines, own[row.SourceRow])
		}
		if len(rowLines) > 0 {
			lines, coded = append(lines, rowLines...), append(coded, row)
		}
	}
	if len(lines) == 0 { // коды есть только у строк, которых уже нет в таблице
		return nil, "", nil
	}
	body, err := codesXLSX(lines)
	return body, codesFileName(coded, fmt.Sprintf("коды-%d.xlsx", id)), err
}

// codesLines — строки файла кодов строки row: код коробки, артикул, код — по коду в строке. Код коробки — rowBox и номер
// коробки в 3 знака (15271-003-002): коды по порядку, в коробку — «Пар в коробке»; его нет — поровну на «Коробок» с
// округлением вверх; коды сверх коробок — в последнюю. Нет rowBox — пусто.
func codesLines(row Row, codes []string) [][]string {
	box, article := rowBox(row), row.Cells["article"].Value
	boxes, _ := parseCount(row.Cells["boxes"].Value)
	perBox, ok := parseCount(row.Cells["pairsPerBox"].Value)
	if !ok || perBox <= 0 {
		perBox = (len(codes) + boxes - 1) / max(boxes, 1)
	}
	lines := make([][]string, 0, len(codes))
	for i, code := range codes {
		line := []string{"", article, code}
		if box != "" {
			line[0] = fmt.Sprintf("%s-%03d", box, min(i/max(perBox, 1)+1, boxes))
		}
		lines = append(lines, line)
	}
	return lines
}

// codesXLSX — файл Excel кодов: лист «Коды», заголовки «Код коробки», «Артикул», «Код маркировки», под ними lines, все
// ячейки — текстом.
func codesXLSX(lines [][]string) ([]byte, error) {
	book := excelize.NewFile()
	defer book.Close()
	const sheet = "Коды"
	if err := book.SetSheetName("Sheet1", sheet); err != nil {
		return nil, err
	}
	lines = append([][]string{{"Код коробки", "Артикул", "Код маркировки"}}, lines...)
	for r, line := range lines {
		for c, value := range line {
			cell, _ := excelize.CoordinatesToCellName(c+1, r+1)
			if err := book.SetCellStr(sheet, cell, value); err != nil {
				return nil, err
			}
		}
	}
	last := "C" + strconv.Itoa(len(lines))
	text, _ := book.NewStyle(&excelize.Style{NumFmt: 49}) // «@»: коды и артикулы — текстом, без перевода в числа
	bold, _ := book.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}, NumFmt: 49})
	_ = book.SetCellStyle(sheet, "A1", last, text)
	_ = book.SetCellStyle(sheet, "A1", "C1", bold)
	_ = book.AddIgnoredErrors(sheet, "A1:"+last, excelize.IgnoredErrorsNumberStoredAsText)
	_ = book.SetColWidth(sheet, "A", "B", 18)
	_ = book.SetColWidth(sheet, "C", "C", 40)
	buffer, err := book.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

// markingGTIN — GTIN строки заказа: 13 случайных цифр и контрольная цифра GS1 (mod 10, веса 3 и 1 справа налево).
func markingGTIN() (string, error) {
	digits, err := randomText("0123456789", 13)
	if err != nil {
		return "", err
	}
	return digits + gs1Check(digits), nil
}

// gs1Check — контрольная цифра GS1 к цифрам digits.
func gs1Check(digits string) string {
	sum := 0
	for i := range len(digits) {
		d := int(digits[len(digits)-1-i] - '0')
		if i%2 == 0 {
			d *= 3
		}
		sum += d
	}
	return strconv.Itoa((10 - sum%10) % 10)
}

// markingCode — код маркировки (имитация кода обуви): «01» + GTIN (14 цифр) + «21» + серийный номер из 13 случайных
// знаков serialAlphabet; 31 знак.
func markingCode(gtin string) (string, error) {
	serial, err := randomText(serialAlphabet, 13)
	if err != nil {
		return "", err
	}
	return "01" + gtin + "21" + serial, nil
}

// randomText — n случайных знаков alphabet (ASCII, до 256 знаков) из crypto/rand, без перекоса: байты за последним
// полным кругом алфавита отбрасываются.
func randomText(alphabet string, n int) (string, error) {
	limit := 256 - 256%len(alphabet)
	out := make([]byte, 0, n)
	buf := make([]byte, n+8)
	for len(out) < n {
		if _, err := rand.Read(buf); err != nil {
			return "", fmt.Errorf("random marking code: %w", err)
		}
		for _, b := range buf {
			if int(b) < limit && len(out) < n {
				out = append(out, alphabet[int(b)%len(alphabet)])
			}
		}
	}
	return string(out), nil
}
