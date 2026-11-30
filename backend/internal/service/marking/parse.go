package marking

// Чтение Excel поставщика: выбор листа и строки заголовков, строки данных, размеры и пересчёт количеств.

import (
	"bytes"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
	"github.com/xuri/excelize/v2"
)

func containsAny(text string, parts ...string) bool {
	return slices.ContainsFunc(parts, func(part string) bool { return strings.Contains(text, part) })
}

// classifyHeader — какое поле за заголовком столбца; sizesText — размеры текстом. Порядок важен:
// «Материал верха КШП» и «Наименование КШП» не наши; «Кол-во пар в 1 коробке» — пар в коробке, а не итого.
func classifyHeader(header string) string {
	h := NormKey(header)
	switch {
	case h == "":
		return ""
	case containsAny(h, "артикул", "款号"):
		return "article"
	case containsAny(h, "кшп"):
		return ""
	case containsAny(h, "каблук", "鞋跟"):
		return "heel"
	case containsAny(h, "подкладк", "内衬", "鞋里") || h == "подклад":
		return "lining"
	case containsAny(h, "материал подошв", "鞋底") || h == "подошвы" || h == "подошва":
		return "sole"
	case containsAny(h, "материал верха", "鞋面") || h == "материал":
		return "upper"
	case containsAny(h, "цвет", "颜色"):
		return "color"
	case containsAny(h, "марка", "бренд", "品牌"):
		return "brand"
	case containsAny(h, "жен", "муж", "性别") || h == "пол":
		return "gender"
	case containsAny(h, "пар в 1 коробке", "пар в одной коробке", "в кор", "单箱双数", "一个大盒双数"):
		return "pairsPerBox"
	case containsAny(h, "общее кол-во пар", "итого пар", "总双数", "кол-во, ед") || h == "пар":
		return "totalPairs"
	case containsAny(h, "коробок", "кол-во, кор", "件数", "箱数") || h == "корб":
		return "boxes"
	case containsAny(h, "размер", "ростовка", "配码"):
		return "sizesText"
	case containsAny(h, "наименование", "описание", "品名"):
		return "name"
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

// sizeColumns — столбцы размеров: не меньше трёх заголовков-размеров подряд.
func sizeColumns(row []string) map[int]string {
	columns := map[int]string{}
	var run []int
	flush := func() {
		if len(run) >= 3 {
			for _, c := range run {
				columns[c] = strings.TrimSpace(row[c])
			}
		}
		run = run[:0]
	}
	for c, cell := range row {
		if sizeHeader(cell) {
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
	columns   map[string]int // поле → столбец
	sizesText int            // столбец размеров текстом, -1 — нет
	qtyCol    int            // столбец количеств к размерам текстом (справа, без заголовка), -1 — нет
	sizeCols  map[int]string // столбец → размер
	data      []int          // индексы строк данных
}

// findLayout — строка заголовков среди первых 20 (где распознано больше всего полей); nil — нет столбца артикула.
func findLayout(rows [][]string) *layout {
	header, best := -1, 0
	for i := 0; i < min(20, len(rows)); i++ {
		if count := len(headerColumns(rows[i])); count > best {
			header, best = i, count
		}
	}
	if header < 0 {
		return nil
	}
	candidates := headerColumns(rows[header])
	if len(candidates["article"]) == 0 {
		return nil
	}
	nonEmpty := func(col int) int {
		count := 0
		for _, row := range rows[header+1:] {
			if cellAt(row, col) != "" {
				count++
			}
		}
		return count
	}
	l := &layout{rows: rows, columns: map[string]int{}, sizesText: -1, qtyCol: -1}
	// «Модель поставщика/артикул» бывает пустой рядом с настоящим «артикул»: берём столбец, где больше значений.
	article := candidates["article"][0]
	for _, col := range candidates["article"][1:] {
		if nonEmpty(col) > nonEmpty(article) {
			article = col
		}
	}
	for key, cols := range candidates {
		if key != "sizesText" {
			l.columns[key] = cols[0]
		}
	}
	l.columns["article"] = article

	l.sizeCols = sizeColumns(rows[header])
	if len(l.sizeCols) == 0 && header+1 < len(rows) && cellAt(rows[header+1], article) == "" {
		l.sizeCols = sizeColumns(rows[header+1]) // двухстрочный заголовок
	}

	for i := header + 1; i < len(rows); i++ {
		value := cellAt(rows[i], article)
		if value == "" || classifyHeader(value) == "article" || containsAny(NormKey(value), "итого", "всего", "合计", "total") {
			continue
		}
		l.data = append(l.data, i)
	}

	// Размеры текстом: из нескольких кандидатов — тот, что чаще разбирается в размеры с количествами.
	// Количества бывают в соседнем справа столбце, только если у него нет заголовка.
	qtyCol := func(col int) int {
		if cellAt(rows[header], col+1) != "" {
			return -1
		}
		return col + 1
	}
	bestParsed := -1
	for _, col := range candidates["sizesText"] {
		parsed := 0
		for _, i := range l.data {
			if _, counts, _ := parseSizesText(cellAt(rows[i], col), cellAt(rows[i], qtyCol(col))); counts != nil {
				parsed++
			}
		}
		if parsed > bestParsed {
			l.sizesText, l.qtyCol, bestParsed = col, qtyCol(col), parsed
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

// Parse читает Excel (.xlsx или .xls) и применяет словарь. learned — прошлые решения человека:
// ключ field + "\x00" + NormKey(source) → значение; они важнее словаря. sheet "" — лист выбирается сам.
func Parse(file io.ReaderAt, size int64, fileName, sheet string, learned map[string]string) (*Result, error) {
	var book *excelize.File
	var err error
	if strings.HasSuffix(strings.ToLower(fileName), ".xls") {
		converted, convErr := goods.XLSToXLSX(file, size)
		if convErr != nil {
			return nil, &service.ValidationError{Field: "file", Message: "Не удалось прочитать файл .xls: " + convErr.Error()}
		}
		book, err = excelize.OpenReader(bytes.NewReader(converted))
	} else {
		book, err = excelize.OpenReader(io.NewSectionReader(file, 0, size))
	}
	if err != nil {
		return nil, &service.ValidationError{Field: "file", Message: "Не удалось открыть файл Excel: " + err.Error()}
	}
	defer book.Close()

	result := &Result{FileName: fileName, Sheets: book.GetSheetList(), Fields: Fields()}
	if sheet != "" && !slices.Contains(result.Sheets, sheet) {
		return nil, &service.ValidationError{Field: "sheet", Message: "В файле нет листа «" + sheet + "»"}
	}
	var chosen *layout
	bestScore := -1
	for _, name := range result.Sheets {
		if sheet != "" && name != sheet {
			continue
		}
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
		if l := findLayout(rows); l != nil {
			if score := l.score(); score > bestScore {
				chosen, bestScore, result.Sheet = l, score, name
			}
		}
	}
	if chosen == nil {
		return nil, &service.ValidationError{Field: "file", Message: "Не нашёл в файле столбец с артикулом"}
	}
	if len(chosen.data) > MaxRows {
		return nil, &service.ValidationError{Field: "file", Message: "Слишком много строк: больше 5000"}
	}
	for _, i := range chosen.data {
		row, raw := chosen.row(chosen.rows[i], learned)
		result.Rows = append(result.Rows, Row{SourceRow: i + 1, Cells: row})
		result.raw = append(result.raw, raw)
	}
	return result, nil
}

// row — 15 ячеек одной строки данных и её сырые значения.
func (l *layout) row(row []string, learned map[string]string) (map[string]Cell, map[string]string) {
	raw := map[string]string{}
	for key, col := range l.columns {
		raw[key] = cellAt(row, col)
	}
	cells := map[string]Cell{}
	text := func(value string) Cell { return Cell{Source: value, Value: value, Status: StatusOK} }
	cells["brand"] = brand(raw["brand"], learned)
	cells["article"] = text(raw["article"])
	cells["color"] = color(raw["color"], learned)
	cells["kind"] = kind(raw["name"], learned)
	if raw["gender"] != "" {
		cells["gender"], cells["child"] = genderCells(raw["gender"], true, learned)
	} else {
		cells["gender"], cells["child"] = genderCells(raw["name"], false, learned)
	}
	cells["usage"] = usage(raw["name"], cells["child"].Value, learned)
	for _, field := range []string{"upper", "lining", "sole"} {
		cells[field] = material(field, raw[field], learned)
	}
	cells["heel"] = text(raw["heel"])
	sizes, source, unclear := l.sizes(row)
	cells["sizes"], cells["boxes"], cells["pairsPerBox"], cells["totalPairs"] = countCells(sizes, source, raw["boxes"], raw["pairsPerBox"], raw["totalPairs"])
	if sizes := cells["sizes"]; unclear {
		sizes.Status, sizes.Note = StatusAsk, strings.TrimPrefix(sizes.Note+"; не ясно, что значат цифры в скобках", "; ")
		cells["sizes"] = sizes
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

// sizes — пары по размерам из строки: столбцы размеров, если в них есть числа, иначе текст. source — что было в файле;
// unclear — в тексте количества цифрой на размер, среди них 0.
func (l *layout) sizes(row []string) ([]sizeQty, string, bool) {
	cols := make([]int, 0, len(l.sizeCols))
	for col := range l.sizeCols {
		cols = append(cols, col)
	}
	slices.Sort(cols)
	var sizes []sizeQty
	for _, col := range cols {
		if qty, ok := parseCount(cellAt(row, col)); ok && qty > 0 {
			sizes = append(sizes, sizeQty{l.sizeCols[col], qty})
		}
	}
	if len(sizes) > 0 {
		return sizes, formatSizes(sizes, 1), false
	}
	source := cellAt(row, l.sizesText)
	labels, counts, unclear := parseSizesText(source, cellAt(row, l.qtyCol))
	for i, qty := range counts {
		if qty > 0 {
			sizes = append(sizes, sizeQty{labels[i], qty})
		}
	}
	return sizes, source, unclear
}

var digitsRe = regexp.MustCompile(`\d+`)

func isSize(text string) bool {
	n, err := strconv.Atoi(text)
	return err == nil && n >= 10 && n <= 50
}

// parseSizesText разбирает размеры текстом: «36-40 (12221)», «36-37-38-39-40（ 1-2-3-2-2）»,
// «36,37,38 (1,2,2)», «40-41,42-43 (4,4)», «36 37 38» с количествами «1 2 3» в соседнем справа столбце.
// labels nil — размеров нет; counts nil — размеры есть, количеств нет. unclear — количества цифрой на размер и среди
// них 0: «35-36 (10)» бывает и «35 — 1 пара», и «10 пар сдвоенного размера».
func parseSizesText(text, next string) (labels []string, counts []int, unclear bool) {
	text = strings.NewReplacer("（", "(", "）", ")", "，", ",").Replace(strings.TrimSpace(text))
	sizesPart, qtyPart := text, ""
	if at := strings.Index(text, "("); at >= 0 {
		sizesPart, qtyPart = strings.TrimSpace(text[:at]), text[at+1:]
	} else if strings.Contains(text, " ") {
		qtyPart = next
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

// parseCount — целое неотрицательное число из ячейки; нецелое или не число — false.
func parseCount(text string) (int, bool) {
	n, err := strconv.Atoi(strings.ReplaceAll(strings.TrimSpace(text), " ", ""))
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
	if S == 0 {
		sizesCell = ask(source, "в файле нет количества по размерам")
	} else {
		switch {
		case S == T:
			sizesCell = Cell{Source: source, Value: formatSizes(sizes, 1), Status: StatusOK}
		case B > 0 && (S*B == T || T == 0): // T == 0 здесь — в файле нет ни итога, ни пар в коробке
			sizesCell = fixed(source, formatSizes(sizes, B), fmt.Sprintf("в файле на одну коробку, умножено на %d", B))
			if T == 0 {
				totalCell = recount(totalCell, total, S*B, "посчитано по размерам", "")
				if B > 1 {
					sizesCell = ask(source, fmt.Sprintf("в файле нет итога пар: размеры посчитаны как на одну коробку и умножены на %d — проверьте", B))
					sizesCell.Value = formatSizes(sizes, B)
					sizesCell.Reason = ReasonSizes
				}
			}
			T = S * B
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
