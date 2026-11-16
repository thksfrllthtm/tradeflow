package trademarks

import (
	"os"
	"testing"
)

// Страница реестра на gov.kz (фрагмент, 2026-11-16): файл .xls и дата его выкладки из пути /uploads/ГГГГ/М/Д/.
func TestParseSourceFile(t *testing.T) {
	page, err := os.ReadFile("testdata/kgd_trois_page_fragment.txt")
	if err != nil {
		t.Fatal(err)
	}
	file, ok := parseSourceFile(string(page))
	want := SourceFile{URL: "https://www.gov.kz/uploads/2026/11/9/08774af72874ed5d43491f685f0cf46e07f40be385b2a44dab5840e6e386788c_original.33900032.xls", Date: "2026-11-09"}
	if !ok || file != want {
		t.Fatalf("%v %+v", ok, file)
	}
	// Из нескольких файлов — самый новый; без .xls — не найдено.
	file, ok = parseSourceFile(`"/uploads/2026/8/26/a_original.1.xls" "/uploads/2026/10/3/b_original.2.xlsx"`)
	if !ok || file.Date != "2026-10-03" {
		t.Fatalf("%+v", file)
	}
	if _, ok := parseSourceFile(`"/uploads/2025/3/17/x_original.1.svg"`); ok {
		t.Fatal("svg — не файл реестра")
	}
}
