package marking

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

// Настоящий .xls поставщика: 316 строк обуви, у каждой своя PNG (314 картинок, две повторяются). Фото у тех же
// номеров строк, что дал разбор (XLSToXLSX не сдвигает строки), — в том числе на листе с клиентом и после Continue
// за Obj, где лежат фигуры после первой записи MsoDrawing.
func TestPhotosXLS(t *testing.T) {
	const name = "volkova_order.xls"
	data, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	result := parseFile(t, name, "")
	photos := Photos(bytes.NewReader(data), int64(len(data)), name, result.Sheet)
	if result.Sheet != "Обработка" || len(result.Rows) != 316 || len(photos) != 316 {
		t.Fatalf("лист %q, строк %d, фото %d", result.Sheet, len(result.Rows), len(photos))
	}
	for _, row := range result.Rows {
		if photo := photos[row.SourceRow]; !bytes.HasPrefix(photo, []byte("\x89PNG\r\n\x1a\n")) {
			t.Errorf("строка %d (%s): нет PNG", row.SourceRow, row.Cells["article"].Value)
		}
	}
	// Строки и артикулы, фото которых сверены глазами: туфли чёрные, сабо молочные, босоножки коричневые.
	articles := map[int]string{}
	for _, row := range result.Rows {
		articles[row.SourceRow] = row.Cells["article"].Value
	}
	for row, article := range map[int]string{6: "16-BKU13-12-101", 100: "17-CZE31-15-111", 250: "17Y-BKE26-4-203"} {
		if articles[row] != article || photos[row] == nil {
			t.Errorf("строка %d: артикул %q, фото %d байт", row, articles[row], len(photos[row]))
		}
	}
	if bytes.Equal(photos[6], photos[100]) || bytes.Equal(photos[100], photos[250]) {
		t.Error("у разных строк одно фото")
	}
	if got := Photos(bytes.NewReader(data), int64(len(data)), name, "Обработка · L999"); len(got) != 316 {
		t.Errorf("лист с клиентом: %d фото", len(got))
	}
	if got := Photos(bytes.NewReader(data), int64(len(data)), name, "Нет такого"); len(got) != 0 {
		t.Errorf("нет листа: %d фото", len(got))
	}
	// Обрезанный и испорченный файл (заголовок, середина рисунков) — без паники: фото нет или только уцелевшие.
	garbled := bytes.Clone(data)
	copy(garbled[len(data)/3:], bytes.Repeat([]byte{0xff}, 1<<16))
	for _, broken := range [][]byte{data[:len(data)/2], data[:600], garbled, append(bytes.Repeat([]byte{0xff}, 4096), data[4096:]...)} {
		if got := Photos(bytes.NewReader(broken), int64(len(broken)), name, result.Sheet); len(got) > 316 {
			t.Errorf("испорченный файл: %d фото", len(got))
		}
	}
}
