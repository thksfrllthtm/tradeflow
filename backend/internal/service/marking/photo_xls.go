package marking

// Фото строк в .xls (BIFF8). grate рисунки не читает (xls.readWithoutDrawings), поэтому поток Workbook разбирается
// здесь: картинки — из MsoDrawingGroup (хранилище BStore, MS-ODRAW), их места — из MsoDrawing листа (якорь
// OfficeArtClientAnchorSheet: строки и столбцы как в файле, с нуля).

import (
	"bufio"
	"encoding/binary"
	"io"
	"os"
	"strings"
	"unicode/utf16"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
	"github.com/east-trans-logistic/import-calculator/backend/internal/thirdparty/grate/xls/cfb"
)

// Записи BIFF8.
const (
	xlsBOF            = 0x0809
	xlsEOF            = 0x000A
	xlsBoundSheet     = 0x0085
	xlsFilePass       = 0x002F
	xlsContinue       = 0x003C
	xlsDrawingGroup   = 0x00EB
	xlsDrawing        = 0x00EC
	xlsObj            = 0x005D
	xlsMaxDrawingSize = 512 << 20 // склеенные рисунки листа или книги больше — не читаем
)

// xlsImages — фото листа sheet .xls строками, как goods.SpanningImages для .xlsx (Own и Covers); «TDSheet · L999» —
// лист TDSheet. Не CFB, зашифрован, нет листа или фото — пусто.
// ponytail: объединённые ячейки не учитываются (в .xlsx фото в объединённой ячейке — всем её строкам); читать
// MergeCells листа, если поставщики .xls ставят одно фото на объединённую ячейку.
func xlsImages(file io.ReaderAt, size int64, sheet string) (images []goods.SpanningImage, files [][]byte) {
	// Чужие файлы: на битых границах — паника, а не ошибка; фото тогда просто нет.
	defer func() {
		if recover() != nil {
			images, files = nil, nil
		}
	}()
	// cfb открывает книгу только по имени файла (как goods.XLSToXLSX).
	temp, err := os.CreateTemp("", "marking-*.xls")
	if err != nil {
		return nil, nil
	}
	defer os.Remove(temp.Name())
	_, err = io.Copy(temp, io.NewSectionReader(file, 0, size))
	if closeErr := temp.Close(); err != nil || closeErr != nil {
		return nil, nil
	}
	doc, err := cfb.Open(temp.Name())
	if err != nil {
		return nil, nil
	}
	defer doc.Close()
	stream, err := doc.Open("Workbook")
	if err != nil {
		if stream, err = doc.Open("Book"); err != nil {
			return nil, nil
		}
	}
	group, drawing := xlsDrawings(stream, sheet)
	pictures := xlsPictures(group)
	for _, anchor := range xlsAnchors(drawing) {
		if anchor.pib < 1 || anchor.pib > len(pictures) || pictures[anchor.pib-1] == nil {
			continue
		}
		files = append(files, pictures[anchor.pib-1])
		// Как в goods.spanningImages: своя — строка начала; покрытые целиком — строго между началом и концом.
		for row := anchor.top; row <= max(anchor.top, anchor.bottom); row++ {
			images = append(images, goods.SpanningImage{
				GoodsParseImage: goods.GoodsParseImage{SourceRow: row + 1, DataIndex: len(files) - 1},
				Own:             row == anchor.top,
				Covers:          row > anchor.top && row < anchor.bottom,
			})
		}
	}
	return images, files
}

// xlsDrawings — склеенные данные MsoDrawingGroup книги и MsoDrawing листа sheet (каждая запись — с её Continue).
// Continue после Obj — тоже рисунок листа: так Excel пишет фигуры после первой записи (в volkova_order.xls — 267 из 316).
// Лист находится по BoundSheet8: имя → смещение его BOF в потоке; вложенные подпотоки листа (диаграммы) пропускаются.
func xlsDrawings(stream io.Reader, sheet string) (group, drawing []byte) {
	reader := bufio.NewReaderSize(stream, 1<<16)
	sheets := map[string]int64{} // имя листа → смещение BOF
	header := make([]byte, 4)
	var pos int64
	depth, inTarget := 0, false
	var last uint16 // последняя запись не Continue
	for {
		if _, err := io.ReadFull(reader, header); err != nil {
			break
		}
		kind, length := binary.LittleEndian.Uint16(header), int(binary.LittleEndian.Uint16(header[2:]))
		at := pos
		pos += int64(4 + length)
		data := make([]byte, length)
		if _, err := io.ReadFull(reader, data); err != nil {
			break
		}
		switch kind {
		case xlsFilePass: // зашифрованная книга: рисунки тоже зашифрованы
			return nil, nil
		case xlsBOF:
			depth++
			if depth == 1 {
				start, ok := sheetAt(sheets, sheet)
				inTarget = ok && at == start
			}
		case xlsEOF:
			depth--
			if depth == 0 && inTarget {
				return group, drawing
			}
		case xlsBoundSheet:
			if len(data) > 8 {
				sheets[xlsShortString(data[6:])] = int64(binary.LittleEndian.Uint32(data))
			}
		}
		if kind != xlsContinue {
			last = kind
		}
		switch {
		case last == xlsDrawingGroup && depth == 1 && len(group) < xlsMaxDrawingSize:
			group = append(group, data...)
		case (last == xlsDrawing || last == xlsObj && kind == xlsContinue) && depth == 1 && inTarget && len(drawing) < xlsMaxDrawingSize:
			drawing = append(drawing, data...)
		}
	}
	return group, drawing
}

// sheetAt — смещение BOF листа sheet; «TDSheet · L999», которого среди листов нет, — лист TDSheet (как в Photos).
func sheetAt(sheets map[string]int64, sheet string) (int64, bool) {
	if at, ok := sheets[sheet]; ok {
		return at, true
	}
	if cut := strings.LastIndex(sheet, clientSep); cut >= 0 {
		at, ok := sheets[sheet[:cut]]
		return at, ok
	}
	return 0, false
}

// xlsShortString — ShortXLUnicodeString: cch, флаг (1 — UTF-16, 0 — младшие байты символов), символы.
func xlsShortString(data []byte) string {
	count, wide := int(data[0]), data[1]&1 == 1
	chars := make([]uint16, 0, count)
	for i := range count {
		if wide {
			chars = append(chars, binary.LittleEndian.Uint16(data[2+2*i:]))
		} else {
			chars = append(chars, uint16(data[2+i]))
		}
	}
	return string(utf16.Decode(chars))
}

// artRecord — запись OfficeArt: тип, recInstance, данные; контейнер — ver 0xF.
type artRecord struct {
	kind, instance uint16
	container      bool
	body           []byte
}

// artRecords — записи OfficeArt подряд одного уровня; запись за границей данных обрезается по ней.
func artRecords(data []byte) []artRecord {
	var out []artRecord
	for len(data) >= 8 {
		verInstance, kind := binary.LittleEndian.Uint16(data), binary.LittleEndian.Uint16(data[2:])
		length := uint64(binary.LittleEndian.Uint32(data[4:]))
		data = data[8:]
		length = min(length, uint64(len(data)))
		out = append(out, artRecord{kind: kind, instance: verInstance >> 4, container: verInstance&0xF == 0xF, body: data[:length]})
		data = data[length:]
	}
	return out
}

// xlsPictures — картинки BStore по порядку (pib — номер с единицы): PNG и JPEG; другие форматы, картинки вне
// записи и больше goods.MaxGoodsParseImageBytes — nil.
func xlsPictures(group []byte) [][]byte {
	var out [][]byte
	for _, dgg := range artRecords(group) {
		if dgg.kind != 0xF000 {
			continue
		}
		for _, store := range artRecords(dgg.body) {
			if store.kind != 0xF001 {
				continue
			}
			for _, entry := range artRecords(store.body) {
				blip := entry
				if entry.kind == 0xF007 { // OfficeArtFBSE: 36 байт, имя cbName байт, затем BLIP
					blip = artRecord{}
					if len(entry.body) >= 36 && 36+int(entry.body[33]) <= len(entry.body) {
						if inner := artRecords(entry.body[36+int(entry.body[33]):]); len(inner) > 0 {
							blip = inner[0]
						}
					}
				}
				out = append(out, blipPicture(blip))
			}
		}
	}
	return out
}

// blipPicture — картинка записи BLIP: PNG или JPEG (RGB, CMYK) после UID (одного или двух — по recInstance) и
// байта tag; остальное — nil.
func blipPicture(blip artRecord) []byte {
	var skip int
	switch {
	case blip.kind == 0xF01D && blip.instance == 0x46A, blip.kind == 0xF02A && blip.instance == 0x6E2,
		blip.kind == 0xF01E && blip.instance == 0x6E0:
		skip = 17
	case blip.kind == 0xF01D && blip.instance == 0x46B, blip.kind == 0xF02A && blip.instance == 0x6E3,
		blip.kind == 0xF01E && blip.instance == 0x6E1:
		skip = 33
	default:
		return nil
	}
	if len(blip.body) <= skip || len(blip.body)-skip > goods.MaxGoodsParseImageBytes {
		return nil
	}
	return blip.body[skip:]
}

// xlsAnchor — картинка листа: номер в BStore и строки начала и конца якоря (с нуля).
type xlsAnchor struct{ pib, top, bottom int }

// xlsAnchors — картинки рисунка листа: фигуры OfficeArtSpContainer (и в группах) со свойством pib (0x0104) и
// якорем OfficeArtClientAnchorSheet.
func xlsAnchors(drawing []byte) []xlsAnchor {
	var out []xlsAnchor
	var walk func(records []artRecord)
	walk = func(records []artRecord) {
		for _, record := range records {
			switch {
			case record.kind == 0xF004:
				if anchor, ok := shapeAnchor(artRecords(record.body)); ok {
					out = append(out, anchor)
				}
			case record.container:
				walk(artRecords(record.body))
			}
		}
	}
	walk(artRecords(drawing))
	return out
}

func shapeAnchor(records []artRecord) (xlsAnchor, bool) {
	anchor, hasPib, hasAnchor := xlsAnchor{}, false, false
	for _, record := range records {
		switch record.kind {
		case 0xF00B: // FOPT: recInstance свойств по 6 байт — opid, значение
			for i := 0; i < int(record.instance) && 6*i+6 <= len(record.body); i++ {
				property := record.body[6*i:]
				if binary.LittleEndian.Uint16(property)&0x3FFF == 0x0104 {
					anchor.pib, hasPib = int(binary.LittleEndian.Uint32(property[2:])), true
				}
			}
		case 0xF010: // flags, colL, dxL, rwT, dyT, colR, dxR, rwB, dyB
			if len(record.body) >= 18 {
				anchor.top, anchor.bottom = int(binary.LittleEndian.Uint16(record.body[6:])), int(binary.LittleEndian.Uint16(record.body[14:]))
				hasAnchor = true
			}
		}
	}
	return anchor, hasPib && hasAnchor
}
