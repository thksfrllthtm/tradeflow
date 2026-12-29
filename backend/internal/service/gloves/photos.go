package gloves

// Фото из файла поставщика. Картинки там «плавающие»: якорь бывает чуть выше или ниже своей строки, поэтому картинка
// относится к ячейке, в которую попадает её центр. goods.SpanningImages не подходит: не отдаёт колонку картинки.

import (
	"bytes"
	"encoding/xml"
	"image"
	_ "image/jpeg" // декодеры для image.DecodeConfig и decisions.ImageThumb
	_ "image/png"
	"net/http"
	"path"
	"strings"

	"github.com/xuri/excelize/v2"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/decisions"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
)

// photoMaxPixels — картинку больше не декодируем: память.
const photoMaxPixels = 40_000_000

// photoCell — ячейка с фото: строка листа с нуля и заголовок колонки (colGlovePhoto или colPackPhoto).
type photoCell struct {
	row   int
	title string
}

type drawingMarker struct {
	Col    int   `xml:"col"`
	ColOff int64 `xml:"colOff"`
	Row    int   `xml:"row"`
	RowOff int64 `xml:"rowOff"`
}

type drawingAnchor struct {
	XMLName xml.Name
	From    drawingMarker  `xml:"from"`
	To      *drawingMarker `xml:"to"` // нет — oneCellAnchor, размер в Ext
	Ext     struct {
		CX int64 `xml:"cx,attr"`
		CY int64 `xml:"cy,attr"`
	} `xml:"ext"`
	Blip struct {
		Embed string `xml:"embed,attr"`
	} `xml:"pic>blipFill>blip"`
}

// sheetPhotos — фото колонок 手套图片 и 包装图片 в строках first…end-1 (с нуля). Две картинки в ячейке — первая.
// Картинок нет или их разметка не читается — пусто: без фото файл всё равно разбирается.
func sheetPhotos(book *excelize.File, sheet string, first, end int, columns map[string]int) map[photoCell][]byte {
	photos := map[photoCell][]byte{}
	titles := map[int]string{} // колонка → заголовок
	last := 0
	for _, title := range []string{colGlovePhoto, colPackPhoto} {
		if column, ok := columns[title]; ok {
			titles[column] = title
			last = max(last, column)
		}
	}
	if len(titles) == 0 {
		return photos
	}
	put := func(row, column int, data []byte) {
		cell := photoCell{row, titles[column]}
		if cell.title != "" && row >= first && row < end && photos[cell] == nil && isPhoto(data) {
			photos[cell] = data
		}
	}

	// Границы строк и колонок в EMU (1 pt = 12700, 1 px = 9525).
	rowEdges := edges(end, func(i int) float64 {
		height, _ := book.GetRowHeight(sheet, i+1)
		return height * 12700
	})
	columnEdges := edges(last+1, func(i int) float64 {
		name, _ := excelize.ColumnNumberToName(i + 1)
		width, _ := book.GetColWidth(sheet, name)
		return width * 7 * 9525 // символ — 7 px, шрифт книги по умолчанию
	})
	merged, _ := book.GetMergeCells(sheet)
	for _, part := range relations(book, firstSheetPart(book), "/drawing") {
		media := relations(book, part, "/image")
		var anchors struct {
			Items []drawingAnchor `xml:",any"`
		}
		if xml.Unmarshal(bookPart(book, part), &anchors) != nil {
			continue
		}
		for _, anchor := range anchors.Items {
			target := media[anchor.Blip.Embed]
			if target == "" || anchor.XMLName.Local == "absoluteAnchor" {
				continue
			}
			to := drawingMarker{Row: -1, Col: -1}
			if anchor.To != nil {
				to = *anchor.To
			}
			row := center(rowEdges, anchor.From.Row, anchor.From.RowOff, to.Row, to.RowOff, anchor.Ext.CY)
			column := center(columnEdges, anchor.From.Col, anchor.From.ColOff, to.Col, to.ColOff, anchor.Ext.CX)
			if row < 0 || column < 0 {
				continue
			}
			// Фото в объединённой ячейке относится ко всем её строкам.
			top, bottom := mergedRows(merged, row, column)
			for row := top; row <= min(bottom, end-1); row++ {
				put(row, column, bookPart(book, target))
			}
		}
	}

	// Картинки «в ячейке» (Excel и WPS DISPIMG) — где плавающей нет.
	for row := first; row < end; row++ {
		for column, title := range titles {
			if photos[photoCell{row, title}] != nil {
				continue
			}
			name, _ := excelize.CoordinatesToCellName(column+1, row+1)
			pictures, _ := book.GetPictures(sheet, name)
			for _, picture := range pictures {
				if picture.InsertType != excelize.PictureInsertTypePlaceOverCells {
					put(row, column, picture.File)
				}
			}
		}
	}
	return photos
}

// edges — границы count строк или колонок: edges[i] — начало i-й, последняя — конец.
func edges(count int, size func(int) float64) []float64 {
	out := make([]float64, count+1)
	for i := range count {
		out[i+1] = out[i] + size(i)
	}
	return out
}

// center — номер строки или колонки, в которую попадает середина картинки от from+fromOff до to+toOff (to < 0 — длиной
// length); -1 — картинка начинается за границами.
func center(edges []float64, from int, fromOff int64, to int, toOff, length int64) int {
	count := len(edges) - 1
	// Смещение больше самой ячейки Excel считает её краем.
	position := func(i int, offset int64) float64 {
		if i >= count {
			return edges[count]
		}
		return min(edges[i]+max(0, float64(offset)), edges[i+1])
	}
	if from < 0 || from >= count {
		return -1
	}
	start := position(from, fromOff)
	finish := start + float64(length)
	if to >= 0 {
		finish = position(max(to, from), toOff)
	}
	middle := (start + finish) / 2
	for i := from; i < count; i++ {
		if middle < edges[i+1] {
			return i
		}
	}
	return count - 1
}

// mergedRows — строки (с нуля) объединённой ячейки, в которую входит клетка; не объединена — сама строка.
func mergedRows(merged []excelize.MergeCell, row, column int) (int, int) {
	for _, cell := range merged {
		firstColumn, firstRow, err1 := excelize.CellNameToCoordinates(cell.GetStartAxis())
		lastColumn, lastRow, err2 := excelize.CellNameToCoordinates(cell.GetEndAxis())
		if err1 == nil && err2 == nil && firstRow <= row+1 && row+1 <= lastRow && firstColumn <= column+1 && column+1 <= lastColumn {
			return firstRow - 1, lastRow - 1
		}
	}
	return row, row
}

func bookPart(book *excelize.File, name string) []byte {
	value, _ := book.Pkg.Load(name)
	data, _ := value.([]byte)
	return data
}

// firstSheetPart — путь первого листа в архиве книги.
func firstSheetPart(book *excelize.File) string {
	const workbook = "xl/workbook.xml"
	var data struct {
		Sheets []struct {
			ID string `xml:"id,attr"`
		} `xml:"sheets>sheet"`
	}
	if xml.Unmarshal(bookPart(book, workbook), &data) != nil || len(data.Sheets) == 0 {
		return ""
	}
	return relations(book, workbook, "/worksheet")[data.Sheets[0].ID]
}

// relations — связи части архива нужного типа (по окончанию): id → путь части.
func relations(book *excelize.File, part, kind string) map[string]string {
	var data struct {
		Items []struct {
			ID     string `xml:"Id,attr"`
			Type   string `xml:"Type,attr"`
			Target string `xml:"Target,attr"`
		} `xml:"Relationship"`
	}
	out := map[string]string{}
	if part == "" || xml.Unmarshal(bookPart(book, path.Join(path.Dir(part), "_rels", path.Base(part)+".rels")), &data) != nil {
		return out
	}
	for _, item := range data.Items {
		if !strings.HasSuffix(item.Type, kind) {
			continue
		}
		if target, absolute := strings.CutPrefix(item.Target, "/"); absolute {
			out[item.ID] = path.Clean(target)
		} else {
			out[item.ID] = path.Join(path.Dir(part), item.Target)
		}
	}
	return out
}

func isPhoto(data []byte) bool {
	kind := http.DetectContentType(data)
	return (kind == "image/jpeg" || kind == "image/png") && len(data) <= goods.MaxGoodsParseImageBytes
}

// thumb — фото как data URL JPEG не больше size по большей стороне; "" — фото нет, не читается или слишком большое.
func thumb(photo []byte, size, quality int) string {
	config, _, err := image.DecodeConfig(bytes.NewReader(photo))
	if err != nil || int64(config.Width)*int64(config.Height) > photoMaxPixels {
		return ""
	}
	return decisions.ImageThumb(photo, size, quality)
}
