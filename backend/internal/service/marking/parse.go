package marking

// Чтение Excel поставщика: выбор листа и строки заголовков, строки данных, размеры и пересчёт количеств.

import (
	"archive/zip"
	"bytes"
	"cmp"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
	"github.com/xuri/excelize/v2"
)

func containsAny(text string, parts ...string) bool {
	return slices.ContainsFunc(parts, func(part string) bool { return strings.Contains(text, part) })
}

// classifyHeader — какое поле за заголовком столбца; sizesText — размеры текстом. Порядок важен:
// «Материал верха КШП» и «Наименование КШП» не наши; «Кол-во пар в 1 коробке» и «Кол-во пар в месте» — пар в коробке,
// «Кол-во мест» — коробки, а не итого. Голое «подошв» — не подошва: есть «Метод крепления подошвы». quantity —
// «Количество» из 1С: итого пар, только если на листе нет столбца итого (findLayout). Английские «pairs», «ctn» —
// целыми словами: «PAIRS/CTN», «QTY/CTN» — пар в коробке, «CTN NO.», «G.W./CTN» — не наши.
func classifyHeader(header string) string {
	h := NormKey(header)
	words := strings.FieldsFunc(h, notWordRune)
	hasWord := func(list ...string) bool {
		return slices.ContainsFunc(words, func(word string) bool { return slices.Contains(list, word) })
	}
	perBox := strings.Contains(h, "/") || hasWord("per")
	switch {
	case h == "":
		return ""
	case containsAny(h, "артикул", "款号"):
		return "article"
	case containsAny(h, "кшп"):
		return ""
	// «Цвет подкладки» — не подкладка и не цвет обуви.
	case containsAny(h, "цвет", "颜色", "color") && containsAny(h, "подклад", "под-ка", "内衬", "鞋里", "内里", "подошв", "鞋底", "каблук", "鞋跟"):
		return ""
	case containsAny(h, "каблук", "鞋跟"):
		return "heel"
	case containsAny(h, "подклад", "под-ка", "内衬", "鞋里", "内里"):
		return "lining"
	case containsAny(h, "материал подошв", "материал подошев", "материал низа", "鞋底") || h == "подошвы" || h == "подошва":
		return "sole"
	case containsAny(h, "материал верх", "матириал верх", "鞋面") || h == "материал":
		return "upper"
	case containsAny(h, "цвет", "颜色", "color"):
		return "color"
	case containsAny(h, "марка", "бренд", "品牌") || h == "тм":
		return "brand"
	case containsAny(h, "вид обуви", "类型") || h == "вид":
		return "kind"
	case containsAny(h, "сезон"):
		return "season"
	// «жен», «муж» — с начала слова: «Изображение» — не пол.
	case slices.ContainsFunc(words, func(word string) bool { return strings.HasPrefix(word, "жен") || strings.HasPrefix(word, "муж") }) ||
		containsAny(h, "性别") || h == "пол":
		return "gender"
	case containsAny(h, "пар в 1 коробке", "пар в одной коробке", "в кор", "пар в месте", "в одном месте", "单箱双数", "一个大盒双数") ||
		strings.HasPrefix(h, "1 короб") ||
		perBox && hasWord("pairs", "qty", "双数") && hasWord("ctn", "ctns", "carton", "cartons", "箱"):
		return "pairsPerBox"
	case containsAny(h, "общее кол-во пар", "итого пар", "пар всего", "总双数", "кол-во, ед") || h == "пар" ||
		hasWord("pairs") && !perBox:
		return "totalPairs"
	case containsAny(h, "коробок", "кол-во, кор", "кол-во мест", "件数", "箱数") || h == "корб" || h == "мест" ||
		hasWord("ctn", "ctns", "cartons") && !perBox && !hasWord("no"):
		return "boxes"
	case containsAny(h, "размер", "ростовка", "配码"):
		return "sizesText"
	case containsAny(h, "наименование", "номенклатура", "описание", "品名"):
		return "name"
	case h == "количество" || h == "кол-во":
		return "quantity"
	}
	return ""
}

func headerColumns(row []string) map[string][]int {
	columns := map[string][]int{}
	for c, cell := range row {
		if key := classifyHeader(cell); key != "" {
			columns[key] = append(columns[key], c)
		}
	}
	return columns
}

func cellAt(row []string, index int) string {
	if index < 0 || index >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[index])
}

// sizeHeader — заголовок столбца размера: «36» или сдвоенный «36-37».
func sizeHeader(text string) bool {
	parts := strings.Split(strings.TrimSpace(text), "-")
	first, err := strconv.Atoi(parts[0])
	if err != nil || first < 16 || first > 48 {
		return false
	}
	if len(parts) == 1 {
		return true
	}
	second, err := strconv.Atoi(parts[1])
	return len(parts) == 2 && err == nil && second == first+1 && second <= 48
}

// sizeLabel — размер из заголовка столбца: «36», «Размер 36» → «36».
func sizeLabel(text string) string { return strings.TrimPrefix(NormKey(text), "размер ") }

// sizeColumns — столбцы размеров: не меньше трёх заголовков-размеров подряд.
func sizeColumns(row []string) map[int]string {
	columns := map[int]string{}
	var run []int
	flush := func() {
		if len(run) >= 3 {
			for _, c := range run {
				columns[c] = sizeLabel(row[c])
			}
		}
		run = run[:0]
	}
	for c, cell := range row {
		if sizeHeader(sizeLabel(cell)) {
			run = append(run, c)
		} else {
			flush()
		}
	}
	flush()
	return columns
}

// layout — где на листе заголовок, какие столбцы чьи и какие строки — данные.
type layout struct {
	rows      [][]string
	header    int            // строка заголовков
	sub       bool           // под ней подзаголовок
	sizeRow   int            // строка, где размеры столбцов sizeCols
	columns   map[string]int // поле → столбец
	sizesText int            // столбец размеров текстом, -1 — нет
	qtyCol    int            // столбец количеств к размерам текстом (справа, без заголовка), -1 — нет
	sizeCols  map[int]string // столбец → размер
	data      []int          // индексы строк данных
	clients   []client       // заказы нескольких клиентов (≥2), иначе nil
	// clientNote — клиент не выбран: коробки и итого каждой строки — вопрос с этой заметкой.
	clientNote string
	clientCode string // код клиента, чьи коробки и итого взяты; "" — клиент один
}

// client — столбцы коробок и итого одного клиента (-1 — нет).
type client struct {
	code         string
	boxes, total int
}

// clientRe — код клиента в заголовке группы: «Quantity 订单 L999».
var clientRe = regexp.MustCompile(`(?:^|[^A-Za-z0-9])([A-Za-z]{1,2}\d{3,5})(?:[^A-Za-z0-9]|$)`)

// clientGroups — заказы нескольких клиентов: в строке заголовков не меньше двух нераспознанных ячеек с кодом клиента
// (объединённая ячейка — текст в первом столбце группы), под каждой до следующей в подзаголовке есть коробки или итого.
// Иначе nil.
func clientGroups(header, sub []string) []client {
	var clients []client
	var starts []int
	for c, cell := range header {
		if m := clientRe.FindStringSubmatch(cell); m != nil && classifyHeader(cell) == "" {
			clients, starts = append(clients, client{m[1], -1, -1}), append(starts, c)
		}
	}
	if len(clients) < 2 {
		return nil
	}
	for i := range clients {
		end := len(sub)
		if i+1 < len(starts) {
			end = starts[i+1]
		}
		for c := starts[i]; c < end; c++ {
			switch classifyHeader(cellAt(sub, c)) {
			case "boxes":
				if clients[i].boxes < 0 {
					clients[i].boxes = c
				}
			case "totalPairs":
				if clients[i].total < 0 {
					clients[i].total = c
				}
			}
		}
		if clients[i].boxes < 0 && clients[i].total < 0 {
			return nil
		}
	}
	return clients
}

// useClient — коробки и итого из столбцов клиента i; note — вопрос на этих ячейках, "" — без вопроса.
func (l *layout) useClient(i int, note string) {
	for key, col := range map[string]int{"boxes": l.clients[i].boxes, "totalPairs": l.clients[i].total} {
		if col < 0 {
			delete(l.columns, key)
		} else {
			l.columns[key] = col
		}
	}
	l.clientNote, l.clientCode = note, l.clients[i].code
}

// brandColumn — столбец марки по значениям, когда нет заголовка (GIOVANNI BRUNO: марка в «Код товара»): свободный
// столбец, где не меньше чем в 90% строк данных значение — марка из списка сайта; -1 — нет.
func (l *layout) brandColumn() int {
	brands := map[string]bool{}
	for _, option := range Options("brand") {
		brands[NormKey(option)] = true
	}
	taken := map[int]bool{}
	for _, col := range l.columns {
		taken[col] = true
	}
	width := 0
	for _, i := range l.data {
		width = max(width, len(l.rows[i]))
	}
	for col := 0; col < width; col++ {
		if taken[col] {
			continue
		}
		count := 0
		for _, i := range l.data {
			if brands[NormKey(cellAt(l.rows[i], col))] {
				count++
			}
		}
		if count*10 >= len(l.data)*9 {
			return col
		}
	}
	return -1
}

// findLayout — строка заголовков среди первых 20: со столбцом артикула и больше всего распознанных полей
// (подзаголовок «CTN | Pairs» без артикула заголовком не станет); nil — нет столбца артикула.
func findLayout(rows [][]string) *layout {
	header, best := -1, 0
	for i := 0; i < min(20, len(rows)); i++ {
		if columns := headerColumns(rows[i]); len(columns) > best && len(columns["article"]) > 0 {
			header, best = i, len(columns)
		}
	}
	if header < 0 {
		return nil
	}
	candidates := headerColumns(rows[header])
	nonEmpty := func(col int) int {
		count := 0
		for _, row := range rows[header+1:] {
			if cellAt(row, col) != "" {
				count++
			}
		}
		return count
	}
	l := &layout{rows: rows, header: header, columns: map[string]int{}, sizesText: -1, qtyCol: -1}
	// «Модель поставщика/артикул» бывает пустой рядом с настоящим «артикул»: берём столбец, где больше значений.
	article := candidates["article"][0]
	for _, col := range candidates["article"][1:] {
		if nonEmpty(col) > nonEmpty(article) {
			article = col
		}
	}
	// Двухстрочный заголовок: строка под ним без артикула, где не меньше двух полей (размеры — тоже поле), —
	// подзаголовок; строка раздела «Женская обувь» — нет. Его ячейки — для столбцов, не распознанных основной строкой
	// или распознанных только как «Количество» (объединённая ячейка над «Кол-во мест | Пар в месте»): основная важнее,
	// её столбцы в candidates идут первыми. Артикул — только из основной.
	var sub []string
	if header+1 < len(rows) && cellAt(rows[header+1], article) == "" {
		next := rows[header+1]
		fields := headerColumns(next)
		delete(fields, "article")
		if len(sizeColumns(next)) > 0 {
			fields["sizes"] = nil
		}
		if len(fields) >= 2 {
			sub = next
		}
	}
	for c, cell := range sub {
		key, main := classifyHeader(cell), classifyHeader(cellAt(rows[header], c))
		if key == "" || key == "article" || main != "" && main != "quantity" {
			continue
		}
		candidates[key] = append(candidates[key], c)
		if main == "quantity" {
			candidates["quantity"] = slices.DeleteFunc(candidates["quantity"], func(col int) bool { return col == c })
		}
	}
	// Подкладка дважды с одинаковым заголовком, а подошвы нет — ошибка шапки: во втором столбце подошва (RUBBER, ЭВА).
	if lining := candidates["lining"]; len(lining) == 2 && len(candidates["sole"]) == 0 &&
		NormKey(cellAt(rows[header], lining[0])) == NormKey(cellAt(rows[header], lining[1])) &&
		NormKey(cellAt(sub, lining[0])) == NormKey(cellAt(sub, lining[1])) {
		candidates["sole"], candidates["lining"] = lining[1:], lining[:1]
	}
	for key, cols := range candidates {
		if key != "sizesText" && key != "quantity" {
			l.columns[key] = cols[0]
		}
	}
	l.columns["article"] = article
	if _, ok := l.columns["totalPairs"]; !ok && len(candidates["quantity"]) > 0 {
		l.columns["totalPairs"] = candidates["quantity"][0]
	}
	if sub != nil {
		l.sub = true
		l.clients = clientGroups(rows[header], sub)
	}

	// Размеры — в строке заголовка или до трёх строк ниже, пока в них нет артикула (между — служебные строки).
	l.sizeCols, l.sizeRow = sizeColumns(rows[header]), header
	for i := header + 1; len(l.sizeCols) == 0 && i <= header+3 && i < len(rows) && cellAt(rows[i], article) == ""; i++ {
		l.sizeCols, l.sizeRow = sizeColumns(rows[i]), i
	}

	for i := header + 1; i < len(rows); i++ {
		value := cellAt(rows[i], article)
		if value == "" || classifyHeader(value) == "article" || containsAny(NormKey(value), "итого", "всего", "合计", "total") {
			continue
		}
		l.data = append(l.data, i)
	}

	if _, ok := l.columns["brand"]; !ok && len(l.data) > 0 {
		if col := l.brandColumn(); col >= 0 {
			l.columns["brand"] = col
		}
	}

	// Размеры текстом: из нескольких кандидатов (кроме столбцов размеров «Размер 35») — тот, что чаще разбирается в
	// размеры с количествами. Количества бывают в соседнем справа столбце, только если у него нет заголовка, или в
	// другом столбце размеров (TOFA: «Размеры» 36-41, «Размерная сетка» 112211).
	qtyCol := func(col int) int {
		if cellAt(rows[header], col+1) != "" {
			return -1
		}
		return col + 1
	}
	var texts []int
	for _, col := range candidates["sizesText"] {
		if _, ok := l.sizeCols[col]; !ok {
			texts = append(texts, col)
		}
	}
	bestParsed := -1
	for _, col := range texts {
		qtys := []int{qtyCol(col)}
		for _, other := range texts {
			if other != col {
				qtys = append(qtys, other)
			}
		}
		for _, q := range qtys {
			parsed := 0
			for _, i := range l.data {
				if _, counts, _ := parseSizesText(cellAt(rows[i], col), cellAt(rows[i], q)); counts != nil {
					parsed++
				}
			}
			if parsed > bestParsed {
				l.sizesText, l.qtyCol, bestParsed = col, q, parsed
			}
		}
	}
	return l
}

// score — сколько полей листа заполнено хотя бы в одной строке данных.
func (l *layout) score() int {
	filled := map[string]bool{}
	for _, i := range l.data {
		row := l.rows[i]
		for key, col := range l.columns {
			if cellAt(row, col) != "" {
				filled[key] = true
			}
		}
		if cellAt(row, l.sizesText) != "" {
			filled["sizes"] = true
		}
		for col := range l.sizeCols {
			if cellAt(row, col) != "" {
				filled["sizes"] = true
			}
		}
	}
	return len(filled)
}

// Пределы листа: строк с запасом на шапку и справочные листы (строк данных — до MaxRows), столбцов.
const (
	maxSheetRows = 20000
	maxColumns   = 200
)

// Parse читает Excel (.xlsx или .xls) и применяет словарь. sheet "" — лист выбирается сам.
func Parse(file io.ReaderAt, size int64, fileName, sheet string) (*Result, error) {
	var book *excelize.File
	var err error
	if strings.HasSuffix(strings.ToLower(fileName), ".xls") {
		converted, convErr := goods.XLSToXLSX(file, size)
		if convErr != nil {
			return nil, &service.ValidationError{Field: "file", Message: "Не удалось прочитать файл .xls: " + convErr.Error()}
		}
		book, err = excelize.OpenReader(bytes.NewReader(converted))
	} else {
		book, _, err = openXLSX(file, size)
	}
	if err != nil {
		return nil, &service.ValidationError{Field: "file", Message: "Не удалось открыть файл Excel: " + err.Error()}
	}
	defer book.Close()

	// Лист с заказами нескольких клиентов в списке листов — сам лист (клиент не выбран: первый клиент, коробки и итого —
	// вопрос) и по листу на клиента: «TDSheet», «TDSheet · L999», «TDSheet · LS7721». sheet — лист книги с клиентом
	// или без. Коды клиентов повторяются — лист не делится, коробки и итого — вопрос.
	names := book.GetSheetList()
	result := &Result{FileName: fileName, Fields: Fields()}
	noSheet := &service.ValidationError{Field: "sheet", Message: "В файле нет листа «" + sheet + "»"}
	bookSheet, clientCode := sheet, ""
	if at := strings.LastIndex(sheet, clientSep); at >= 0 && !slices.Contains(names, sheet) {
		bookSheet, clientCode = sheet[:at], sheet[at+len(clientSep):]
	}
	if sheet != "" && !slices.Contains(names, bookSheet) {
		return nil, noSheet
	}
	var chosen *layout
	bestScore := -1
	for _, name := range names {
		selected := sheet == "" || name == bookSheet
		rows, err := readSheet(book, name)
		if err != nil {
			if selected {
				return nil, err
			}
			result.Sheets = append(result.Sheets, name) // не выбранный лист со сбоем только называется
			continue
		}
		l := findLayout(rows)
		result.Sheets = append(result.Sheets, name)
		var codes []string
		if l != nil {
			for _, c := range l.clients {
				codes = append(codes, c.code)
			}
		}
		unique := slices.Compact(slices.Sorted(slices.Values(codes)))
		split := len(codes) > 0 && len(unique) == len(codes)
		if split {
			for _, code := range codes {
				result.Sheets = append(result.Sheets, name+clientSep+code)
			}
		}
		if l == nil || !selected {
			continue
		}
		label := name
		i := slices.Index(codes, clientCode)
		switch {
		case split && i >= 0:
			l.useClient(i, "")
			label = name + clientSep + clientCode
		case clientCode != "":
			return nil, noSheet
		case split:
			l.useClient(0, fmt.Sprintf("в файле заказы нескольких клиентов (%s): выберите лист с нужным клиентом", strings.Join(codes, ", ")))
		case len(codes) > 0:
			l.useClient(0, fmt.Sprintf("в файле заказы нескольких клиентов с одинаковым кодом (%s): коробки и итого взяты у первого — проверьте", strings.Join(unique, ", ")))
		}
		if score := l.score(); score > bestScore {
			chosen, bestScore, result.Sheet = l, score, label
		}
	}
	if chosen == nil {
		return nil, &service.ValidationError{Field: "file", Message: "Не нашёл в файле столбец с артикулом"}
	}
	if len(chosen.data) > MaxRows {
		return nil, &service.ValidationError{Field: "file", Message: "Слишком много строк: больше 5000"}
	}
	for _, i := range chosen.data {
		row, raw := chosen.row(chosen.rows[i])
		result.Rows = append(result.Rows, Row{SourceRow: i + 1, Cells: row})
		result.raw = append(result.raw, raw)
	}
	askArticles(result.Rows)
	return result, nil
}

// askArticles — артикул, выбивающийся из файла, — вопрос человеку; сам артикул не правим, вариант — без лишних слов.
// Лишнее: марка строки (значение или текст из файла, от 2 символов) отдельным словом без учёта регистра — всегда;
// после неё — слова после первого, если у большинства (больше половины) непустых артикулов файла одно слово.
// ponytail: марка из нескольких слов отдельным словом не найдётся — сверять подряд идущие слова, если такие марки будут.
func askArticles(rows []Row) {
	filled, single := 0, 0
	for _, row := range rows {
		if words := strings.Fields(row.Cells["article"].Value); len(words) > 0 {
			filled++
			if len(words) == 1 {
				single++
			}
		}
	}
	oneWord := single*2 > filled
	for _, row := range rows {
		cell := row.Cells["article"]
		var brands []string
		for _, text := range []string{row.Cells["brand"].Value, row.Cells["brand"].Source} {
			if text = strings.TrimSpace(text); utf8.RuneCountInString(text) >= 2 {
				brands = append(brands, text)
			}
		}
		var kept, extra []string
		for _, word := range strings.Fields(cell.Value) {
			if slices.ContainsFunc(brands, func(b string) bool { return strings.EqualFold(b, word) }) {
				extra = append(extra, word)
			} else {
				kept = append(kept, word)
			}
		}
		if oneWord && len(kept) > 1 {
			extra, kept = append(extra, kept[1:]...), kept[:1]
		}
		if len(extra) == 0 || len(kept) == 0 {
			continue
		}
		cell.Status, cell.Note = StatusAsk, "в артикуле лишнее: «"+strings.Join(extra, " ")+"»?"
		cell.Options = []string{strings.Join(kept, " ")}
		row.Cells["article"] = cell
	}
}

// openXLSX — книга .xlsx без содержимого картинок: excelize держит в памяти весь файл и все его части, а фото
// поставщиков — почти весь вес файла (в .xlsx на 91 МБ — 91 МБ картинок). Вместо картинки xl/media/… в книге
// лежит её имя в архиве (stubs = true): строкам картинки не нужны, Photos читает нужные сама (mediaFiles). Архив
// не читается zip'ом (зашифрованная книга) — книга целиком, как есть (stubs = false).
func openXLSX(file io.ReaderAt, size int64) (book *excelize.File, stubs bool, err error) {
	if lite, liteErr := withMediaStubs(file, size); liteErr == nil {
		book, err = excelize.OpenReader(bytes.NewReader(lite))
		return book, true, err
	}
	book, err = excelize.OpenReader(io.NewSectionReader(file, 0, size))
	return book, false, err
}

// withMediaStubs — копия архива, где картинки xl/media/… заменены их именами; остальные записи копируются сжатыми
// как есть, без перепаковки.
func withMediaStubs(file io.ReaderAt, size int64) ([]byte, error) {
	archive, err := zip.NewReader(file, size)
	if err != nil {
		return nil, err
	}
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for _, entry := range archive.File {
		if isMedia(entry.Name) && !entry.FileInfo().IsDir() {
			w, err := writer.CreateHeader(&zip.FileHeader{Name: entry.Name, Method: zip.Store})
			if err == nil {
				_, err = io.WriteString(w, entry.Name)
			}
			if err != nil {
				return nil, err
			}
			continue
		}
		raw, err := entry.OpenRaw()
		if err != nil {
			return nil, err
		}
		header := entry.FileHeader
		w, err := writer.CreateRaw(&header)
		if err == nil {
			_, err = io.Copy(w, raw)
		}
		if err != nil {
			return nil, err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func isMedia(name string) bool {
	return strings.HasPrefix(strings.ToLower(strings.ReplaceAll(name, "\\", "/")), "xl/media/")
}

// clientSep — разделитель листа и клиента в имени листа: «TDSheet · L999».
const clientSep = " · "

// readSheet — строки листа в пределах maxSheetRows × maxColumns.
func readSheet(book *excelize.File, name string) ([][]string, error) {
	rows, err := book.GetRows(name)
	if err != nil {
		return nil, &service.ValidationError{Field: "file", Message: "Не удалось прочитать лист «" + name + "»"}
	}
	if len(rows) > maxSheetRows {
		return nil, &service.ValidationError{Field: "file", Message: fmt.Sprintf("Лист «%s» содержит больше %d строк", name, maxSheetRows)}
	}
	for _, row := range rows {
		if len(row) > maxColumns {
			return nil, &service.ValidationError{Field: "file", Message: fmt.Sprintf("Лист «%s» содержит больше %d столбцов", name, maxColumns)}
		}
	}
	return rows, nil
}

// row — 16 ячеек одной строки данных и её сырые значения.
func (l *layout) row(row []string) (map[string]Cell, map[string]string) {
	raw := map[string]string{}
	for key, col := range l.columns {
		raw[key] = cellAt(row, col)
	}
	cells := map[string]Cell{}
	text := func(value string) Cell { return Cell{Source: value, Value: value, Status: StatusOK} }
	cells["brand"] = brand(raw["brand"])
	cells["article"] = text(raw["article"])
	cells[nameField] = Cell{Status: StatusOK}
	cells["color"] = color(raw["color"])
	// label — подпись столбца поля для Cell.From; "" — столбца нет. Столбец из подзаголовка (над ним группа
	// «Quantity 订单 L999» или «Количество») — заголовок из подзаголовка.
	label := func(key string) string {
		col, ok := l.columns[key]
		if !ok {
			return ""
		}
		titleRow := l.header
		// Пустой основной заголовок columnLabel и так берёт из подзаголовка; здесь — групповой над столбцом.
		if top := cellAt(l.rows[l.header], col); l.sub && (classifyHeader(top) == "quantity" || clientRe.MatchString(top)) &&
			cellAt(l.rows[l.header+1], col) != "" {
			titleRow = l.header + 1
		}
		return l.columnLabel(col, titleRow)
	}
	// orNameLabel — подпись столбца key; его нет или он пуст при непустом наименовании — наименования: текст из него.
	orNameLabel := func(key string) string {
		if _, ok := l.columns[key]; ok && (raw[key] != "" || raw["name"] == "") {
			return label(key)
		}
		return label("name")
	}
	// Столбец «Вид обуви» или «Сезон» не решился («FW24») — решает наименование, если решается.
	orName := func(key string, cell Cell, byName func() Cell) Cell {
		cell.From = orNameLabel(key)
		if cell.Status == StatusPending && raw["name"] != "" {
			if named := byName(); named.Status == StatusOK || named.Status == StatusFixed {
				named.From = label("name")
				return named
			}
		}
		return cell
	}
	cells["kind"] = orName("kind", kind(cmp.Or(raw["kind"], raw["name"])), func() Cell { return kind(raw["name"]) })
	if raw["gender"] != "" {
		cells["gender"], cells["child"] = genderCells(raw["gender"], true)
	} else {
		cells["gender"], cells["child"] = genderCells(raw["name"], false)
	}
	cells["usage"] = orName("season", usage(cmp.Or(raw["season"], raw["name"]), cells["child"].Value),
		func() Cell { return usage(raw["name"], cells["child"].Value) })
	for _, field := range []string{"upper", "lining", "sole"} {
		cells[field] = material(field, raw[field])
	}
	cells["heel"] = text(raw["heel"])
	sizes, source, unclear := l.sizes(row)
	cells["sizes"], cells["boxes"], cells["pairsPerBox"], cells["totalPairs"] = countCells(sizes, source, raw["boxes"], raw["pairsPerBox"], raw["totalPairs"])
	if sizes := cells["sizes"]; unclear {
		sizes.Status, sizes.Note = StatusAsk, strings.TrimPrefix(sizes.Note+"; не ясно, что значат цифры в скобках", "; ")
		cells["sizes"] = sizes
	}
	if l.clientNote != "" {
		for _, key := range []string{"boxes", "totalPairs"} {
			cell := cells[key]
			cell.Status, cell.Note = StatusAsk, strings.TrimPrefix(cell.Note+"; "+l.clientNote, "; ")
			cells[key] = cell
		}
	}
	// From — откуда значение; у посчитанных тоже столбец (объяснение — в заметке). У размеров не нужен: в Source
	// уже столбцы с буквами.
	from := map[string]string{"gender": orNameLabel("gender")}
	for _, key := range []string{"brand", "article", "color", "upper", "lining", "sole", "heel", "boxes", "pairsPerBox", "totalPairs"} {
		from[key] = label(key)
	}
	// «По полу» — только если детская и правда определена по полу, а не вопрос.
	if child := cells["child"]; from["gender"] != "" && child.Status != StatusAsk {
		from["child"] = "по полу, " + from["gender"]
	} else {
		from["child"] = from["gender"]
	}
	for _, key := range []string{"boxes", "totalPairs"} {
		if from[key] != "" && l.clientCode != "" {
			from[key] += ", клиент " + l.clientCode
		}
	}
	for key, text := range from {
		cell := cells[key]
		cell.From = text
		cells[key] = cell
	}
	return cells, raw
}

type sizeQty struct {
	label string
	qty   int
}

func formatSizes(sizes []sizeQty, factor int) string {
	parts := make([]string, len(sizes))
	for i, size := range sizes {
		parts[i] = size.label + "-" + strconv.Itoa(size.qty*factor)
	}
	return strings.Join(parts, ", ")
}

// sourceLine — строка «В файле»: «G «Размерный ряд»: 36 37 38» — подпись столбца (columnLabel) и значение;
// "" — ячейка пустая.
func (l *layout) sourceLine(row []string, col, titleRow int) string {
	value := cellAt(row, col)
	if value == "" {
		return ""
	}
	return l.columnLabel(col, titleRow) + ": " + value
}

// columnLabel — подпись столбца: «G «Размерный ряд»» — буква и заголовок из строки titleRow (пустой — из
// подзаголовка); без заголовка — «G (без заголовка)».
func (l *layout) columnLabel(col, titleRow int) string {
	title := cellAt(l.rows[titleRow], col)
	if title == "" && l.sub && titleRow == l.header {
		title = cellAt(l.rows[l.header+1], col)
	}
	name, _ := excelize.ColumnNumberToName(col + 1)
	if title == "" {
		return name + " (без заголовка)"
	}
	return name + " «" + title + "»"
}

// sizes — пары по размерам из строки: столбцы размеров, если в них есть числа, иначе текст. source — что было в файле:
// по строке на каждый столбец, откуда взяты размеры; unclear — в тексте количества цифрой на размер, среди них 0.
func (l *layout) sizes(row []string) ([]sizeQty, string, bool) {
	cols := make([]int, 0, len(l.sizeCols))
	for col := range l.sizeCols {
		cols = append(cols, col)
	}
	slices.Sort(cols)
	var sizes []sizeQty
	var lines []string
	for _, col := range cols {
		if qty, ok := parseCount(cellAt(row, col)); ok && qty > 0 {
			sizes = append(sizes, sizeQty{l.sizeCols[col], qty})
		}
		if line := l.sourceLine(row, col, l.sizeRow); line != "" {
			lines = append(lines, line)
		}
	}
	if len(sizes) > 0 {
		return sizes, strings.Join(lines, "\n"), false
	}
	labels, counts, unclear := parseSizesText(cellAt(row, l.sizesText), cellAt(row, l.qtyCol))
	for i, qty := range counts {
		if qty > 0 {
			sizes = append(sizes, sizeQty{labels[i], qty})
		}
	}
	lines = lines[:0]
	for _, col := range []int{l.sizesText, l.qtyCol} {
		if line := l.sourceLine(row, col, l.header); line != "" {
			lines = append(lines, line)
		}
	}
	return sizes, strings.Join(lines, "\n"), unclear
}

var digitsRe = regexp.MustCompile(`\d+`)

// sizesQtyRe — размеры через дефис и количества в той же ячейке через пробел или «/»: «36-41 222211», «32-37/111111».
var sizesQtyRe = regexp.MustCompile(`^(\d{2}(?:-\d{2})+)(?:\s+|\s*/\s*)(\d+)$`)

func isSize(text string) bool {
	n, err := strconv.Atoi(text)
	return err == nil && n >= 10 && n <= 50
}

// parseSizesText разбирает размеры текстом: «36-40 (12221)», «36-37-38-39-40（ 1-2-3-2-2）»,
// «36,37,38 (1,2,2)», «40-41,42-43 (4,4)», «36-41 222211», «32-37/111111»; «36 37 38» и «36-37-38» с количествами
// «1 2 3» в next — соседнем справа столбце или другом столбце размеров (если в самой ячейке количеств нет).
// labels nil — размеров нет; counts nil — размеры есть, количеств нет. unclear — количества цифрой на размер и среди
// них 0: «35-36 (10)» бывает и «35 — 1 пара», и «10 пар сдвоенного размера».
func parseSizesText(text, next string) (labels []string, counts []int, unclear bool) {
	text = strings.NewReplacer("（", "(", "）", ")", "，", ",").Replace(strings.TrimSpace(text))
	sizesPart, qtyPart, fromNext := text, next, true
	if at := strings.Index(text, "("); at >= 0 {
		sizesPart, qtyPart, fromNext = strings.TrimSpace(text[:at]), text[at+1:], false
	} else if m := sizesQtyRe.FindStringSubmatch(text); m != nil {
		sizesPart, qtyPart, fromNext = m[1], m[2], false
	}
	if sizesPart == "" {
		return nil, nil, false
	}
	qty := digitsRe.FindAllString(qtyPart, -1)
	if strings.ContainsAny(sizesPart, ", ") {
		tokens := strings.FieldsFunc(sizesPart, func(r rune) bool { return r == ',' || r == ' ' })
		if labels, counts, unclear, ok := sizeQtyList(tokens); ok && !strings.Contains(text, "(") {
			return labels, counts, unclear
		}
		for _, token := range tokens {
			nums := strings.Split(token, "-")
			switch {
			case len(nums) == 1 && isSize(nums[0]):
				labels = append(labels, token)
			case len(nums) == 2 && sizeHeader(token):
				labels = append(labels, token)
			default:
				return nil, nil, false
			}
		}
	} else {
		nums := strings.Split(sizesPart, "-")
		if !slices.ContainsFunc(nums, func(n string) bool { return !isSize(n) }) {
			first, _ := strconv.Atoi(nums[0])
			last, _ := strconv.Atoi(nums[len(nums)-1])
			switch {
			case len(nums) == 2 && last == first+1 && len(qty) == 1 && len(qty[0]) == 1:
				labels = []string{sizesPart} // сдвоенный размер «40-41 (4)»
			case len(nums) == 2 && last > first:
				for size := first; size <= last; size++ {
					labels = append(labels, strconv.Itoa(size))
				}
			default:
				labels = nums
			}
		}
	}
	if len(labels) == 0 {
		return nil, nil, false
	}
	// Соседний столбец — количества, только если размеров не меньше трёх: «36-37» и «12» — сдвоенный размер и 12 пар.
	if fromNext && len(labels) < 3 {
		return labels, nil, false
	}
	if len(qty) == 1 && len(labels) > 1 && len(qty[0]) == len(labels) {
		qty = strings.Split(qty[0], "") // «(12221)» — по цифре на размер
		unclear = slices.Contains(qty, "0")
	}
	if len(qty) != len(labels) {
		return labels, nil, false
	}
	for _, q := range qty {
		n, _ := strconv.Atoi(q)
		counts = append(counts, n)
	}
	return labels, counts, unclear
}

// sizeQtyList — «39-2, 40-2, 41-4»: размер-количество, как в нашей выгрузке. Пара с количеством больше размера
// («40-41», «36-40») похожа на сдвоенный размер или диапазон: если такие все — это не список количеств (ok false),
// если часть — unclear.
func sizeQtyList(tokens []string) (labels []string, counts []int, unclear, ok bool) {
	ambiguous := 0
	for _, token := range tokens {
		size, qty, found := strings.Cut(token, "-")
		s, _ := strconv.Atoi(size)
		n, err := strconv.Atoi(qty)
		if !found || !isSize(size) || err != nil {
			return nil, nil, false, false
		}
		if n > s {
			ambiguous++
		}
		labels = append(labels, size)
		counts = append(counts, n)
	}
	return labels, counts, ambiguous > 0, ambiguous < len(tokens)
}

// parseCount — целое неотрицательное число из ячейки; нецелое или не число — false. Нулевая дробь в один-два знака
// («8.0», «16,00» — так пишут 1С и формат числа в Excel) — целое; «1,000» — не число: похоже на разряды.
func parseCount(text string) (int, bool) {
	text = strings.ReplaceAll(strings.TrimSpace(text), " ", "")
	if whole, frac, ok := strings.Cut(strings.Replace(text, ",", ".", 1), "."); ok && len(frac) >= 1 && len(frac) <= 2 && strings.Trim(frac, "0") == "" {
		text = whole
	}
	n, err := strconv.Atoi(text)
	if err != nil || n < 0 || n > 1_000_000 {
		return 0, false
	}
	return n, true
}

// countCell — число из ячейки; пустая — 0 без вопроса, нечитаемая («10 кор.», «1,200») — вопрос и 0.
func countCell(source string) (Cell, int) {
	if strings.TrimSpace(source) == "" {
		return Cell{Source: source, Status: StatusOK}, 0
	}
	n, ok := parseCount(source)
	if !ok {
		return ask(source, "не удалось прочитать число"), 0
	}
	return Cell{Source: source, Value: strconv.Itoa(n), Status: StatusOK}, n
}

// recount — посчитанное значение вместо ячейки; нечитаемое число из файла остаётся вопросом. by — Cell.By:
// ByCalc только для посчитанного из коробок и пар в коробке — frontend очищает и пересчитывает ячейки с by
// «расчёт», когда коробки или пары в коробке меняются; итого по размерам от коробок не зависит и стёрлось бы,
// поэтому там by пустой.
func recount(current Cell, source string, value int, note, by string) Cell {
	if current.Status == StatusAsk {
		return current
	}
	cell := fixed(source, strconv.Itoa(value), note)
	cell.By = by
	return cell
}

// countCells — размерный ряд на всю строку и количества с пересчётом: S — пар по размерам, B — коробок,
// P — пар в коробке, T — итого пар (0 — нет в файле).
func countCells(sizes []sizeQty, source, boxes, perBox, total string) (sizesCell, boxesCell, perBoxCell, totalCell Cell) {
	boxesCell, B := countCell(boxes)
	perBoxCell, P := countCell(perBox)
	totalCell, T := countCell(total)
	S := 0
	for _, size := range sizes {
		S += size.qty
	}
	if T == 0 && B > 0 && P > 0 {
		T = B * P
		totalCell = recount(totalCell, total, T, "посчитано: коробок × пар в коробке", ByCalc)
	}
	// Коробок нет, итого кратно парам по размерам: размеры даны на одну коробку (TOFA: пар в коробке = сумме размеров;
	// BONAVI из 1С: нет и пар в коробке). Ниже размеры умножаются на коробки.
	// By пустой: коробки frontend не пересчитывает, а пары в коробке посчитаны не из коробок и итого — очищать их при
	// правке коробок не нужно. Пар в коробке нет, а размеров меньше трёх («38 — 1, итого 8») — на коробку ли размеры, не ясно: всё посчитанное — вопрос.
	guessed := false
	if B == 0 && boxesCell.Status == StatusOK && S > 0 && T > S && T%S == 0 {
		switch {
		case P == S:
			B = T / P
		case P == 0 && perBoxCell.Status == StatusOK:
			B, P = T/S, S
			perBoxCell = recount(perBoxCell, perBox, P, "посчитано: пар по размерам на коробку", "")
			guessed = len(sizes) < 3
		}
		if B > 0 {
			boxesCell = recount(boxesCell, boxes, B, "посчитано: итого ÷ пар в коробке", "")
		}
		if guessed {
			const check = "размеров меньше трёх: посчитано как на одну коробку — проверьте"
			boxesCell.Status, boxesCell.Note = StatusAsk, "посчитано: итого ÷ пар по размерам; "+check
			perBoxCell.Status, perBoxCell.Note = StatusAsk, "посчитано: пар по размерам на коробку; "+check
		}
	}
	if S == 0 {
		sizesCell = ask(source, "в файле нет количества по размерам")
	} else {
		switch {
		case S == T:
			sizesCell = Cell{Source: source, Value: formatSizes(sizes, 1), Status: StatusOK}
		case B > 0 && (S*B == T || T == 0): // T == 0 здесь — в файле нет ни итога, ни пар в коробке
			if sizesCell = (Cell{Source: source, Value: formatSizes(sizes, B), Status: StatusOK}); B > 1 {
				sizesCell.Status, sizesCell.Note = StatusFixed, fmt.Sprintf("в файле на одну коробку, умножено на %d", B)
			}
			if T == 0 {
				totalCell = recount(totalCell, total, S*B, "посчитано по размерам", "")
				if B > 1 {
					sizesCell = ask(source, "в файле нет итога пар: размеры посчитаны как на одну коробку и умножены на число коробок — проверьте")
					sizesCell.Value = formatSizes(sizes, B)
					sizesCell.Reason = ReasonSizes
				}
			}
			T = S * B
			if guessed {
				sizesCell = ask(source, "размеров меньше трёх: посчитаны как на одну коробку и умножены на число коробок — проверьте")
				sizesCell.Value = formatSizes(sizes, B)
				sizesCell.Reason = ReasonSizes
			}
		case T == 0 && B == 0:
			T = S
			sizesCell = Cell{Source: source, Value: formatSizes(sizes, 1), Status: StatusOK}
			totalCell = recount(totalCell, total, T, "посчитано по размерам", "")
		default:
			sizesCell = ask(source, fmt.Sprintf("по размерам %d пар, а итого %d", S, T))
			sizesCell.Value = formatSizes(sizes, 1)
			sizesCell.Reason = ReasonSizes
		}
	}
	if P == 0 && B > 0 && T > 0 && T%B == 0 {
		P = T / B
		perBoxCell = recount(perBoxCell, perBox, P, "посчитано: итого ÷ коробок", ByCalc)
	}
	if B > 0 && P > 0 && T > 0 && B*P != T {
		totalCell = ask(total, fmt.Sprintf("коробок %d × пар в коробке %d = %d, а итого %d", B, P, B*P, T))
		totalCell.Value = strconv.Itoa(T)
		totalCell.Reason = ReasonBoxes
	}
	return sizesCell, boxesCell, perBoxCell, totalCell
}
