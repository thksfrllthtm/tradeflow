package marking

// Этап 3 заказа: статусы строк (на обработке, получено, отклонено) и коды маркировки. Коды пока выдуманные — имитация
// кода маркировки обуви, настоящей выдачи с m-ark.asia нет.

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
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
// строка без него пропускается, при rows — ошибка проверки), уже получившая коды пропускается; rejected — с причиной
// note; любой другой статус у получившей коды строки удаляет её коды. Строка, получающая коды впервые, получает и номер
// коробки (BoxNo, по порядку строк таблицы); номер потом не меняется и не снимается. Заказ клиента, ещё не отправленный на модерацию, —
// ConflictError; изменился между чтением и записью — ConflictError. Замечания, проверку и отправку не трогает; изменение
// статусов закрывает клиенту маркировки (SaveMarkingStages), открывает их снова OpenMarks.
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
			if row.Stage != StageRejected && row.Stage != StageReceived {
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
			if !seen[n] {
				seen[n] = true
				targets = append(targets, i)
			}
		}
	}
	// removed — строки, чьи прежние коды удаляются: снятые с «получено» и получающие коды сейчас (остатки кодов от
	// статуса, затёртого гонкой с сохранением таблицы, — SaveFile).
	var removed []int
	var codes []repository.MarkingCode
	var boxless []int // индексы строк table, получающих коды без номера коробки
	issued := map[string]bool{}
	for _, i := range targets {
		row := &table[i]
		if stage != StageReceived {
			removed = append(removed, row.SourceRow)
			row.Stage, row.StageNote, row.Marks = stage, note, 0
			continue
		}
		if row.Stage == StageReceived {
			continue
		}
		// Как проверка программой: «1 200», «12,00» читаются.
		n, ok := parseCount(row.Cells["totalPairs"].Value)
		switch {
		case !ok || n < 1:
			if all {
				continue
			}
			return nil, &service.ValidationError{Field: "rows", Message: fmt.Sprintf("В строке %d не указано «Итого пар»", row.SourceRow)}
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
		row.Stage, row.StageNote, row.Marks = StageReceived, "", n
		if row.BoxNo == 0 {
			boxless = append(boxless, i)
		}
	}
	if all && len(codes) == 0 {
		return nil, &service.ValidationError{Field: "rows", Message: "Нет строк для выдачи кодов: проверьте «Итого пар»"}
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
	err = s.files.SaveMarkingStages(ctx, &file, updatedAt, removed, codes)
	if errors.Is(err, repository.ErrMarkingChanged) {
		return nil, &ConflictError{Message: "Таблица изменилась, повторите"}
	}
	if err != nil {
		return nil, err
	}
	return s.File(ctx, id)
}

// OpenMarks — открыть клиенту маркировки его заказа: до этого полученные строки он видит «на обработке», без кодов. Заказ
// загрузил не клиент, не на модерации или изменился между чтением и записью — ConflictError; не у каждой строки есть
// маркировка или отказ или маркировок нет совсем — ошибка проверки; уже открыт — файл без записи.
func (s *Service) OpenMarks(ctx context.Context, id int64) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	switch {
	case file.CreatedByRole != repository.RoleClient:
		return nil, &ConflictError{Message: "Заказ загрузил не клиент: открывать некому"}
	case file.SentCount == 0:
		return nil, &ConflictError{Message: "Заказ не на модерации"}
	case file.MarksOpenedAt != nil:
		return s.File(ctx, id)
	}
	rows, err := fileRows(file)
	if err != nil {
		return nil, err
	}
	received := false
	for _, row := range rows {
		switch row.Stage {
		case StageReceived:
			received = true
		case StageRejected:
		default:
			return nil, &service.ValidationError{Field: "rows", Message: "Открыть можно, когда у каждой строки есть маркировка или отказ"}
		}
	}
	if !received {
		return nil, &service.ValidationError{Field: "rows", Message: "Открывать нечего: ни у одной строки нет маркировки"}
	}
	err = s.files.OpenMarkingMarks(ctx, id, file.UpdatedAt)
	if errors.Is(err, repository.ErrMarkingChanged) {
		return nil, &ConflictError{Message: "Таблица изменилась, повторите"}
	}
	if err != nil {
		return nil, err
	}
	return s.File(ctx, id)
}

// MarkCodes — коды строки sourceRow заказа по порядку выдачи; нет кодов или клиенту (client) они не открыты (OpenMarks) —
// пустой список, нет заказа — repository.ErrNotFound (администратору requireMarkingFile его не проверяет).
func (s *Service) MarkCodes(ctx context.Context, id int64, sourceRow int, client bool) ([]string, error) {
	// Коды — до доступа: выданные между двумя чтениями (выдача доступ закрывает) клиенту не попадут.
	codes, err := s.files.MarkingCodes(ctx, id, sourceRow)
	if err != nil {
		return nil, err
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
