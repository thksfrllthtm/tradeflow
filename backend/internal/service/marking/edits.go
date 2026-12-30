package marking

// Добавленные строки: до отправки на модерацию владелец (и всегда сотрудник, который ведёт заказ) добавляет их сам (AddRow),
// в отправленном заказе — просит (AskRows), а импортёр добавляет их открытыми для правки или отказывает (DecideRows). Фото у
// такой строки загруженное (SetRowPhoto): в Excel её нет.
//
// Правка строки отправленного заказа: владелец (клиент или поставщик) просит изменить строку с кодами или отклонённую,
// импортёр, который ведёт заказ, или администратор разрешает (коды строки удаляются, строка открыта владельцу) или
// отказывает. Открытую строку владелец меняет (SaveFile), проверяет (CheckFile) и снова отправляет на модерацию (Submit);
// отклонённая до этой отправки остаётся отклонённой: причину владелец видит, пока исправляет.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"log"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/decisions"
)

// errEditShipped — коды строки уже в передаче: ни попросить о правке, ни разрешить её.
var errEditShipped = &ConflictError{Message: "Коды строки уже отправлены: изменить её нельзя"}

// AskRowEdit — владелец кодов userID (MarkingFile.HolderID) просит изменить строку sourceRow своего отправленного заказа id.
// Заказа нет или он чужой — repository.ErrNotFound, строки нет — ошибка проверки. Заказ создал не клиент или поставщик, не
// отправлен, строка не отклонена и её коды не получены, отправлены или нанесены, просьба уже есть или строка уже открыта, заказ
// изменился с чтения — ConflictError.
func (s *Service) AskRowEdit(ctx context.Context, id, userID int64, sourceRow int) (*FileView, error) {
	file, table, row, err := s.ownRow(ctx, id, userID, sourceRow)
	if err != nil {
		return nil, err
	}
	switch {
	case !repository.OrderAuthorRole(file.CreatedByRole) || file.SentCount == 0:
		return nil, &ConflictError{Message: "Просить об изменении строки можно в своём отправленном заказе"}
	case row.Stage != StageRejected && (row.Stage != StageReceived || file.MarksOpenedAt == nil):
		return nil, &ConflictError{Message: "Коды строки ещё не получены"}
	}
	shipped, err := s.files.MarkingRowsShipped(ctx, id, []int{sourceRow})
	switch {
	case err != nil:
		return nil, err
	case shipped: // раньше отметки: у отправленной строки её не снять
		return nil, errEditShipped
	case row.Applied:
		return nil, &ConflictError{Message: "Сначала снимите отметку «Коды нанесены»"}
	case row.Edit == EditOpen: // отклонённая, открытая владельцу
		return nil, &ConflictError{Message: "Строка уже открыта для правки"}
	case row.Edit == EditAsked:
		return nil, &ConflictError{Message: "Просьба уже отправлена"}
	}
	row.Edit, row.EditNote, row.EditAt = EditAsked, "", new(time.Now()) // ответ и отзыв время снимут (setRows)
	view, err := s.saveRowEdit(ctx, file, table, nil, nil)
	if err == nil {
		// Номер — порядковый, как на странице заказа, а не номер строки файла (SourceRow).
		number := 1 + slices.IndexFunc(table, func(row Row) bool { return row.SourceRow == sourceRow })
		n := orderNotice(NoticeEditAsked, fmt.Sprintf("Просят изменить строку %d", number), file)
		n.Detail = noticeDetail(n.Detail, strings.TrimSpace(row.Cells[nameField].Value))
		s.notifyLead(ctx, userID, n, file)
	}
	return view, err
}

// CancelRowEdit — владелец userID отзывает просьбу об изменении строки sourceRow, пока на неё не ответили, или убирает ответ
// с отказом (как CancelRows); ни просьбы, ни отказа или заказ изменился с чтения — ConflictError, остальное — как в AskRowEdit.
func (s *Service) CancelRowEdit(ctx context.Context, id, userID int64, sourceRow int) (*FileView, error) {
	file, table, row, err := s.ownRow(ctx, id, userID, sourceRow)
	if err != nil {
		return nil, err
	}
	if row.Edit != EditAsked && row.Edit != EditRefused {
		return nil, &ConflictError{Message: "Просьбы по этой строке нет"}
	}
	row.Edit, row.EditNote = "", ""
	return s.saveRowEdit(ctx, file, table, nil, nil)
}

// DecideRowEdit — ответ на просьбу изменить строку sourceRow заказа id; кто отвечает, проверяет вызывающий. allow — коды
// строки удаляются (номер коробки остаётся, как при снятии статуса), строка открыта владельцу, отклонённая — со статусом и
// причиной отклонения (их снимет отправка, submitOpen); иначе — отказ с причиной
// note (обязательна). Открытую строку надо проверить заново (dropPrints). Заказ клиента или поставщика не отправлен (его
// вернули на доработку, а просьба о строке с кодами ждёт отправки — как в SetStages, и администратору), просьбы нет, коды
// уже нанесены или отправлены, заказ изменился с чтения — ConflictError.
func (s *Service) DecideRowEdit(ctx context.Context, id int64, sourceRow int, allow bool, note string) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if repository.OrderAuthorRole(file.CreatedByRole) && file.SentCount == 0 {
		return nil, &ConflictError{Message: "Заказ не отправлен на модерацию"}
	}
	table, row, err := tableRow(file, sourceRow)
	if err != nil {
		return nil, err
	}
	if row.Edit != EditAsked {
		return nil, &ConflictError{Message: "Просьбы по этой строке нет: возможно, её отозвали"}
	}
	if allow {
		if row.Applied {
			return nil, &ConflictError{Message: "Коды строки уже нанесены: разрешить правку нельзя"}
		}
		var written []repository.MarkingWriteoff
		if row.Marks > 0 {
			i := slices.IndexFunc(table, func(row Row) bool { return row.SourceRow == sourceRow })
			event, err := rowWriteoff(ctx, id, table, i, repository.MarkingWriteoffEdit)
			if err != nil {
				return nil, err
			}
			written = append(written, event)
		}
		if row.Stage != StageRejected {
			row.Stage, row.StageNote = "", ""
		}
		row.Marks, row.Applied = 0, false
		row.Edit, row.EditNote = EditOpen, ""
		view, err := s.saveRowEdit(ctx, file, table, []int{sourceRow}, written)
		if err == nil {
			s.notifyOwner(ctx, ownerNotice(NoticeEditDecided, "Вам разрешили изменить строку", file), file)
		}
		return view, err
	}
	if note, err = refusalNote(note); err != nil {
		return nil, err
	}
	row.Edit, row.EditNote = EditRefused, note
	view, err := s.saveRowEdit(ctx, file, table, nil, nil)
	if err == nil {
		n := ownerNotice(NoticeEditDecided, "В изменении строки отказано", file)
		n.Detail = file.Name + " · " + note
		s.notifyOwner(ctx, n, file)
	}
	return view, err
}

// CloseRowEdit — забрать разрешение на правку строки sourceRow заказа id (владелец её бросил); кто забирает, проверяет
// вызывающий. Строка снова обычная строка заказа без решения (отклонённая — как была, отклонена) и владельцу закрыта — как
// после его отправки (submitOpen). Значения остаются как есть, проверяет их сотрудник (решение владельца продукта, 2026-12-26):
// ему проверка устарела, а владельцу, если заказ вернут на доработку, перепроверять строку, которую у него забрали, не нужно,
// пока он её не изменит (keepPrints). Строка не на правке или заказ изменился с чтения — ConflictError.
func (s *Service) CloseRowEdit(ctx context.Context, id int64, sourceRow int) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	table, row, err := tableRow(file, sourceRow)
	if err != nil {
		return nil, err
	}
	if row.Edit != EditOpen {
		return nil, &ConflictError{Message: "Строка не на правке: возможно, её уже отправили"}
	}
	row.Edit, row.EditNote = "", ""
	if err := keepPrints(&file, sourceRow); err != nil {
		return nil, err
	}
	return s.saveRowEdit(ctx, file, table, nil, nil)
}

// keepPrints — строка number заказа file после закрытия правки: её отпечаток полей сайта помечается closedMark (без записи).
// Значения владельца остались как есть и проверку не проходили: сотруднику проверка устарела (шаг «Проверка» снова его),
// владельцу — нет, пока он строку не изменит (ownStale). Строку, которую владелец успел проверить сам, не трогает. Проверки не
// было или она старого образца, без отпечатков полей сайта, — ничего: с одним таким отпечатком изменёнными считались бы все
// остальные строки (stale).
func keepPrints(file *repository.MarkingFile, number int) error {
	prints, err := checkPrints(file.CheckedRows)
	if err != nil || !hasSitePrints(prints) {
		return err
	}
	_, row, err := tableRow(*file, number)
	if err != nil {
		return err
	}
	key, print := "s"+strconv.Itoa(number), sitePrint(*row)
	if saved, ok := prints[key]; ok && (saved == "*" || saved == print) {
		return nil
	}
	prints[key] = closedMark + print
	file.CheckedRows, err = json.Marshal(prints)
	return err
}

// refusalNote — причина отказа без пробелов по краям; пустая или длиннее maxStageNote — ошибка проверки.
func refusalNote(note string) (string, error) {
	note = strings.TrimSpace(note)
	switch {
	case note == "":
		return "", &service.ValidationError{Field: "note", Message: "Укажите причину отказа"}
	case utf8.RuneCountInString(note) > maxStageNote:
		return "", &service.ValidationError{Field: "note", Message: fmt.Sprintf("Причина длиннее %d знаков", maxStageNote)}
	}
	return note, nil
}

// maxAskedRows — строк в одной просьбе (AskRows).
const maxAskedRows = 200

// AddRow — пустая строка в конец таблицы заказа id без просьбы; кто меняет заказ, проверяет requireMarkingFile. client —
// добавляет клиент: в отправленном заказе — ConflictError (отправленном и между проверкой доступа и чтением). Строк больше
// MaxRows — ошибка проверки, заказ изменился с чтения — ConflictError.
func (s *Service) AddRow(ctx context.Context, id int64, client bool) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if client && file.SentCount > 0 {
		return nil, errOnModeration
	}
	before := file
	if err := s.appendRows(ctx, &file, 1, ""); err != nil {
		return nil, err
	}
	view, err := s.savedRows(ctx, id, s.files.SaveMarkingTable(ctx, &file, false, false))
	if err == nil {
		s.notifyNeeded(ctx, before, file)
	}
	return view, err
}

// AskRows — автор заказа userID (клиент или поставщик) просит добавить count
// строк (1–maxAskedRows) в свой отправленный заказ id. Заказ не его или не отправлен, просьба уже есть, заказ изменился с
// чтения — ConflictError; число не то или строк станет больше MaxRows — ошибка проверки.
func (s *Service) AskRows(ctx context.Context, id, userID int64, count int) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	switch {
	case file.CreatedBy == nil || *file.CreatedBy != userID || !repository.OrderAuthorRole(file.CreatedByRole) || file.SentCount == 0:
		return nil, &ConflictError{Message: "Просить о новых строках можно в своём отправленном заказе"}
	case count < 1 || count > maxAskedRows:
		return nil, &service.ValidationError{Field: "count", Message: fmt.Sprintf("Укажите число строк от 1 до %d", maxAskedRows)}
	case file.RowCount+count > MaxRows:
		return nil, errTooManyRows
	case file.RowsAsked > 0:
		return nil, &ConflictError{Message: "Просьба уже отправлена"}
	}
	file.RowsAsked, file.RowsNote = count, ""
	view, err := s.savedRows(ctx, id, s.files.SaveMarkingRowsRequest(ctx, &file, false))
	if err == nil {
		s.notifyLead(ctx, userID, orderNotice(NoticeRowsAsked, fmt.Sprintf("Просят добавить строки: %d", count), file), file)
	}
	return view, err
}

// CancelRows — автор заказа userID отзывает просьбу о новых строках или убирает ответ на неё с отказом; убирать нечего — файл
// без записи. Чужой заказ — repository.ErrNotFound, изменился с чтения — ConflictError.
func (s *Service) CancelRows(ctx context.Context, id, userID int64) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if file.CreatedBy == nil || *file.CreatedBy != userID {
		return nil, repository.ErrNotFound
	}
	if file.RowsAsked == 0 && file.RowsNote == "" {
		return s.File(ctx, id)
	}
	file.RowsAsked, file.RowsNote = 0, ""
	return s.savedRows(ctx, id, s.files.SaveMarkingRowsRequest(ctx, &file, false))
}

// DecideRows — ответ на просьбу о новых строках заказа id; кто отвечает, проверяет вызывающий. allow — столько пустых строк,
// сколько просили, в конец таблицы, открытыми владельцу (EditOpen); иначе — отказ с причиной note (обязательна). Просьбы нет
// или заказ изменился с чтения — ConflictError.
func (s *Service) DecideRows(ctx context.Context, id int64, allow bool, note string) (*FileView, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if file.RowsAsked == 0 {
		return nil, &ConflictError{Message: "Просьбы о новых строках нет: возможно, её отозвали"}
	}
	before := file
	if allow {
		note, err = "", s.appendRows(ctx, &file, file.RowsAsked, EditOpen)
	} else {
		note, err = refusalNote(note)
	}
	if err != nil {
		return nil, err
	}
	file.RowsAsked, file.RowsNote = 0, note
	view, err := s.savedRows(ctx, id, s.files.SaveMarkingRowsRequest(ctx, &file, allow))
	if err == nil {
		n := ownerNotice(NoticeRowsDecided, "Вам разрешили добавить строки", file)
		if !allow {
			n.Title, n.Detail = "В добавлении строк отказано", file.Name+" · "+note
		}
		s.notifyOwner(ctx, n, file)
		s.notifyNeeded(ctx, before, file)
	}
	return view, err
}

// savedRows — заказ id после записи с итогом err; изменился с чтения — ConflictError.
func (s *Service) savedRows(ctx context.Context, id int64, err error) (*FileView, error) {
	switch {
	case errors.Is(err, repository.ErrMarkingChanged), errors.Is(err, repository.ErrMarkingSheetChanged):
		return nil, &ConflictError{Message: "Таблица изменилась, повторите"}
	case err != nil:
		return nil, err
	}
	return s.File(ctx, id)
}

// appendRows — n пустых строк (Added, правка — edit) в конец таблицы file и её счётчики, как при сохранении (saveFile), без
// записи. Номер — следующий за наибольшим в таблице; обязательные поля сайта — вопросами. Номер мог быть у удалённой строки:
// её отпечатки проверки убираются (dropPrints). Больше MaxRows — ошибка проверки.
func (s *Service) appendRows(ctx context.Context, file *repository.MarkingFile, n int, edit string) error {
	table, err := fileRows(*file)
	if err != nil {
		return err
	}
	if len(table)+n > MaxRows {
		return errTooManyRows
	}
	last := 0
	for _, row := range table {
		last = max(last, row.SourceRow)
	}
	added := make([]int, n)
	for i := range n {
		added[i] = last + 1 + i
		cells := make(map[string]Cell, len(fieldOrder))
		for _, field := range fieldOrder {
			switch {
			case field.Key == nameField:
			case slices.Contains(requiredFields, field.Key):
				cells[field.Key] = ask("", "Заполните поле")
			default:
				cells[field.Key] = Cell{Status: StatusOK}
			}
		}
		table = append(table, Row{SourceRow: added[i], Cells: cells, Added: true, Edit: edit})
	}
	if err := s.applyRules(ctx, table, file.RulesAppliedAt != nil); err != nil {
		return err
	}
	if err := setRows(file, table); err != nil {
		return err
	}
	return dropPrints(file, table, added)
}

// dropPrints — убрать из file отпечатки последней проверки строк numbers: до новой проверки они считаются изменёнными (stale),
// даже если при прошлой были в замечаниях («*»); rows — все строки заказа с ячейками правила, по ним пересчитывается
// CheckedCount. Без записи.
func dropPrints(file *repository.MarkingFile, rows []Row, numbers []int) error {
	var remarks []Remark
	if err := json.Unmarshal(file.Remarks, &remarks); err != nil {
		return err
	}
	prints, err := checkPrints(file.CheckedRows)
	if err != nil {
		return err
	}
	if prints != nil {
		for _, number := range numbers {
			key := strconv.Itoa(number)
			delete(prints, key)
			delete(prints, "s"+key)
		}
		if file.CheckedRows, err = json.Marshal(prints); err != nil {
			return err
		}
	}
	file.CheckedCount = checkedCount(rows, file.CheckedAt != nil, prints, remarks, false)
	return nil
}

// rowPhotoSize — большая сторона загруженного фото строки в хранилище, px.
const rowPhotoSize = 1600

// SetRowPhoto — фото data (JPG или PNG) добавленной строки sourceRow заказа id: в хранилище (уменьшенное, storedJPEG), ключ — в
// Row.Photo. Картинка не читается, другого формата или больше photoMaxPixels — ошибка проверки; строка не принимает фото —
// ошибка photoRow; хранилище выключено — ConflictError. Заказ изменился с чтения (автосохранение таблицы, пока фото
// грузилось) — ключ ставится заново по свежей таблице, maxSaveAttempts раза подряд — ConflictError. Прежнее фото, фото удалённой строки и не записанное в заказ не удаляются: их уберёт сборка мусора
// (photojobs), ссылки на них больше нет.
func (s *Service) SetRowPhoto(ctx context.Context, id int64, sourceRow int, data []byte, client bool) error {
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	switch {
	case err != nil || format != "jpeg" && format != "png":
		return errPhotoFormat
	case int64(config.Width)*int64(config.Height) > photoMaxPixels:
		return &service.ValidationError{Field: "photo", Message: "Картинка слишком большая"}
	}
	key := ""
	for range maxSaveAttempts {
		file, table, row, err := s.photoRow(ctx, id, sourceRow, client)
		if err != nil {
			return err
		}
		if key == "" { // в хранилище — один раз, когда строка фото принимает
			photo, err := storedJPEG(data)
			if err != nil {
				return err
			}
			if key, err = s.sources.PutMarkingSource(ctx, id, "photo.jpg", bytes.NewReader(photo), int64(len(photo))); err != nil {
				return err
			}
			if key == "" {
				return &ConflictError{Message: "Хранилище файлов не настроено: фото не сохранить"}
			}
		}
		row.Photo = key
		if onRework(file) && row.Stage == StageRejected { // новое фото — тоже исправление, как правка ячеек (saveFile)
			unreject(row)
		}
		updatedAt := file.UpdatedAt
		if err := setRows(&file, table); err != nil {
			return err
		}
		if err := s.files.SaveMarkingStages(ctx, &file, updatedAt, nil, nil); !errors.Is(err, repository.ErrMarkingChanged) {
			return err
		}
	}
	return &ConflictError{Message: "Таблица изменилась, повторите"}
}

// photoRow — заказ id, его таблица и строка sourceRow, если к ней можно загрузить фото. Строки нет или она из файла — ошибка
// проверки; у строки есть коды или client (загружает клиент) в отправленном заказе, а строка не открыта для правки —
// ConflictError.
func (s *Service) photoRow(ctx context.Context, id int64, sourceRow int, client bool) (repository.MarkingFile, []Row, *Row, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return file, nil, nil, err
	}
	table, row, err := tableRow(file, sourceRow)
	switch {
	case err != nil:
	case !row.Added:
		err = &service.ValidationError{Field: "row", Message: "Фото загружается только к добавленной строке"}
	case row.Marks > 0:
		err = codesRowError(sourceRow, client)
	case client && file.SentCount > 0 && row.Edit != EditOpen:
		err = moderatedRowError(sourceRow)
	}
	return file, table, row, err
}

var errPhotoFormat = &service.ValidationError{Field: "photo", Message: "Нужна картинка JPG или PNG"}

// storedJPEG — картинка data для хранилища: JPEG не больше rowPhotoSize по большей стороне (меньшая не увеличивается),
// прозрачное — на белом, снимок с телефона повёрнут по метке EXIF (exifOrientation): в новом файле метки нет. Не
// декодируется — ошибка проверки.
// ponytail: повёрнутое кодируется в JPEG второй раз (небольшая потеря качества); поворачивать до уменьшения, если это станет
// заметно.
func storedJPEG(data []byte) ([]byte, error) {
	_, encoded, ok := strings.Cut(decisions.ImageThumb(data, rowPhotoSize, photoQuality), ",")
	if !ok {
		return nil, errPhotoFormat
	}
	photo, err := base64.StdEncoding.DecodeString(encoded)
	orientation := exifOrientation(data)
	if err != nil || orientation == 1 {
		return photo, err
	}
	small, err := jpeg.Decode(bytes.NewReader(photo))
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	err = jpeg.Encode(&out, oriented(small, orientation), &jpeg.Options{Quality: photoQuality})
	return out.Bytes(), err
}

// exifOrientation — метка Orientation (1–8) из EXIF картинки data: как повернуть её для показа (oriented). Не JPEG, метки нет,
// данные обрезаны или испорчены — 1 (как есть).
func exifOrientation(data []byte) int {
	if !bytes.HasPrefix(data, []byte{0xFF, 0xD8}) {
		return 1
	}
	// Сегменты JPEG до данных картинки (SOS): FF, маркер, длина (2 байта, вместе с собой), содержимое.
	for data = data[2:]; len(data) >= 4 && data[0] == 0xFF && data[1] != 0xDA; {
		if data[1] == 0xFF { // заполнение перед маркером
			data = data[1:]
			continue
		}
		end := 2 + int(binary.BigEndian.Uint16(data[2:]))
		if end < 4 || end > len(data) {
			return 1
		}
		if tiff, ok := bytes.CutPrefix(data[4:end], []byte("Exif\x00\x00")); ok && data[1] == 0xE1 {
			return tiffOrientation(tiff)
		}
		data = data[end:]
	}
	return 1
}

// tiffOrientation — метка Orientation из содержимого EXIF (exifOrientation): порядок байт, смещение первого каталога, в нём —
// число записей по 12 байт (тег, тип, количество, значение).
func tiffOrientation(tiff []byte) int {
	var order binary.ByteOrder = binary.BigEndian
	switch {
	case len(tiff) < 8:
		return 1
	case string(tiff[:2]) == "II":
		order = binary.LittleEndian
	case string(tiff[:2]) != "MM":
		return 1
	}
	start := int64(order.Uint32(tiff[4:]))
	if start+2 > int64(len(tiff)) {
		return 1
	}
	entries := tiff[start+2:]
	for range order.Uint16(tiff[start:]) {
		if len(entries) < 12 {
			return 1
		}
		if order.Uint16(entries) == 0x0112 {
			if value := int(order.Uint16(entries[8:])); value >= 1 && value <= 8 {
				return value
			}
			return 1
		}
		entries = entries[12:]
	}
	return 1
}

// oriented — картинка src, повёрнутая и отражённая для показа по метке EXIF orientation: 2 — зеркально, 3 — на 180°, 4 —
// сверху вниз, 6 и 8 — на 90° по часовой и против, 5 и 7 — то же с отражением (у 5–8 стороны меняются местами), другое — как есть.
func oriented(src image.Image, orientation int) image.Image {
	bounds := src.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	size := image.Rect(0, 0, width, height)
	swap := orientation >= 5 && orientation <= 8
	if swap {
		size = image.Rect(0, 0, height, width)
	}
	out := image.NewRGBA(size)
	for y := range size.Dy() {
		for x := range size.Dx() {
			sx, sy := x, y
			if swap {
				sx, sy = y, x
			}
			switch orientation {
			case 2, 8:
				sx = width - 1 - sx
			case 4, 6:
				sy = height - 1 - sy
			case 3, 7:
				sx, sy = width-1-sx, height-1-sy
			}
			out.Set(x, y, src.At(bounds.Min.X+sx, bounds.Min.Y+sy))
		}
	}
	return out
}

// errNoRowPhoto — на модерацию отправляют добавленную строку без фото (photosMissing).
var errNoRowPhoto = &service.ValidationError{Field: "rows", Message: "В добавленной строке нет фото: загрузите его"}

// photosMissing — среди отправляемых строк rows заказа file есть добавленная без фото. Строка с кодами не в счёт: она закрыта,
// загрузить фото уже нельзя (SetRowPhoto), а возвращённый заказ с ней иначе не отправить. У заказа нет исходника — фото не
// требуется: хранилище выключено, загрузить его некуда.
func photosMissing(file repository.MarkingFile, rows []Row) bool {
	return file.SourceKey != "" && slices.ContainsFunc(rows, func(row Row) bool { return row.Added && row.Photo == "" && row.Marks == 0 })
}

// addedPhotos — загруженные фото добавленных строк из rows: по номеру строки — байты, nil — у строки фото нет. ok — прочитаны
// все: непрочитанное — nil и в журнал.
// ponytail: читаются по одному; параллельно — когда добавленных строк в заказе станут десятки.
func (s *Service) addedPhotos(ctx context.Context, id int64, rows []Row) (photos map[int][]byte, ok bool) {
	photos, ok = map[int][]byte{}, true
	for _, row := range rows {
		if !row.Added {
			continue
		}
		photos[row.SourceRow] = nil
		if row.Photo == "" {
			continue
		}
		data, err := s.storedPhoto(ctx, row.Photo)
		if err != nil {
			log.Printf("marking file %d: row %d photo not read: %v", id, row.SourceRow, err)
			ok = false
			continue
		}
		photos[row.SourceRow] = data
	}
	return photos, ok
}

// storedPhoto — байты фото из хранилища по ключу key.
func (s *Service) storedPhoto(ctx context.Context, key string) ([]byte, error) {
	source, size, release, err := s.sources.MarkingSourceFile(ctx, key)
	if err != nil {
		return nil, err
	}
	defer release()
	return io.ReadAll(io.NewSectionReader(source, 0, size))
}

// withAdded — фото строк из Excel (photos, меняется на месте) с фото добавленных строк added (addedPhotos). Картинка Excel под
// номером добавленной строки — чужая (номер мог быть у пустой или удалённой строки файла): она убирается и когда своего фото нет.
func withAdded(photos, added map[int][]byte) map[int][]byte {
	if photos == nil {
		photos = map[int][]byte{}
	}
	maps.Copy(photos, added)
	maps.DeleteFunc(photos, func(_ int, photo []byte) bool { return photo == nil })
	return photos
}

// ownRow — заказ id владельца кодов userID (чужой — repository.ErrNotFound), его таблица и строка sourceRow в ней.
func (s *Service) ownRow(ctx context.Context, id, userID int64, sourceRow int) (repository.MarkingFile, []Row, *Row, error) {
	file, err := s.files.MarkingFile(ctx, id)
	if err != nil {
		return file, nil, nil, err
	}
	if file.HolderID == nil || *file.HolderID != userID {
		return file, nil, nil, repository.ErrNotFound
	}
	table, row, err := tableRow(file, sourceRow)
	return file, table, row, err
}

// tableRow — таблица заказа file и её строка sourceRow (указатель в таблицу); нет строки — ошибка проверки.
func tableRow(file repository.MarkingFile, sourceRow int) ([]Row, *Row, error) {
	table, err := fileRows(file)
	if err != nil {
		return nil, nil, err
	}
	i := slices.IndexFunc(table, func(row Row) bool { return row.SourceRow == sourceRow })
	if i < 0 {
		return nil, nil, &service.ValidationError{Field: "row", Message: fmt.Sprintf("Строки %d нет в таблице", sourceRow)}
	}
	return table, &table[i], nil
}

// saveRowEdit — записать таблицу table заказа file, только если он не менялся с чтения, удалить коды строк removed и отпечатки
// их проверки (dropPrints), записать списания written этих кодов.
func (s *Service) saveRowEdit(ctx context.Context, file repository.MarkingFile, table []Row, removed []int, written []repository.MarkingWriteoff) (*FileView, error) {
	updatedAt := file.UpdatedAt
	if err := setRows(&file, table); err != nil {
		return nil, err
	}
	if len(removed) > 0 {
		rows, err := fileRows(file) // правило — для счётчика проверенных, в таблицу не пишется
		if err != nil {
			return nil, err
		}
		if err := s.applyRules(ctx, rows, file.RulesAppliedAt != nil); err != nil {
			return nil, err
		}
		if err := dropPrints(&file, rows, removed); err != nil {
			return nil, err
		}
	}
	err := s.files.SaveMarkingStages(ctx, &file, updatedAt, removed, nil, written...)
	switch {
	case errors.Is(err, repository.ErrMarkingChanged):
		return nil, &ConflictError{Message: "Таблица изменилась, повторите"}
	case errors.Is(err, repository.ErrMarkingCodesShipped):
		return nil, errEditShipped
	case err != nil:
		return nil, err
	}
	return s.File(ctx, file.ID)
}
