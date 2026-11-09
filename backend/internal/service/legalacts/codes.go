package legalacts

import (
	"regexp"
	"strconv"
	"strings"
)

// codeRef — код или группа ТН ВЭД из перечня: prefix — только цифры (2–10), partial — с пометкой «из» (или
// диапазон, сведённый к общему началу), exclusion — после «кроме» / «за исключением».
type codeRef struct {
	prefix             string
	partial, exclusion bool
}

var (
	// codeToken — «из 8418 69 000 8», «8517 62 000 9 8517 69 000 0», «из групп 32, 34–36», «из гр. 20»:
	// необязательное «из», необязательное слово «группа/групп/гр.», цифры группами через пробел, диапазон.
	codeToken     = regexp.MustCompile(`(?i)(из\s+)?((?:групп[аыи]?|гр\.|товарн\S*\s+групп\S*)\s*(?:ТН\s*ВЭД(?:\s*ЕАЭС)?\s*:?\s*)?)?(\d[\d ]*\d|\d)(\s*[–—-]\s*(\d[\d ]*\d|\d))?`)
	exclusionWord = regexp.MustCompile(`(?i)кроме|за\s+исключением`)
	codeSplit     = regexp.MustCompile(`[\n,;]+`)
	// notCodes — цифры, которые не коды: даты («18.10.2011»), номера регламентов и актов («030/2012», «№ 831»).
	notCodes = regexp.MustCompile(`\d{1,2}\.\d{1,2}\.\d{2,4}|\d+\s*/\s*\d+|№\s*\d+|\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)\s+\d{4}|\d{4}\s*(?:года|г\.)|\d+(?:[.,]\d+)?\s*(?:см|мм|кг|мг|км|м|л|г|Вт|кВт|кВ|В|Гц|кГц|МГц|ГГц|Па|бар|°)(?:[^А-Яа-яЁёA-Za-z]|$)`)
	// fullCode — код из 10 знаков в записи «9508 21 000 0» (для перечней, выпавших из таблицы в текст).
	fullCode = regexp.MustCompile(`(?:из\s+)?\b\d{4}\s\d{2}\s\d{3}\s\d\b`)
)

// parseCodes — коды ячейки или абзаца. groups — числа без слова «группа» считать группами (2 цифры), как
// в «из следующих групп ТН ВЭД ЕАЭС: 02-05, 07-25». unrecognized — фрагменты с цифрами, из которых код не вышел.
func parseCodes(text string, groups bool) (codes []codeRef, unrecognized []string) {
	text = notCodes.ReplaceAllString(joinBrokenCodes(text), " ")
	exclusion, open := false, 0
	// Режим групп («из групп 32, 34–36, 39») и его «из» действуют через запятые, пока не встретится обычный код.
	groupMode, groupFrom := groups, groups
	for _, segment := range codeSplit.Split(text, -1) {
		segment = strings.TrimSpace(segment)
		if segment == "" {
			continue
		}
		// «кроме» действует до конца сегмента, а внутри скобок — до закрывающей скобки.
		keyword := exclusionWord.FindStringIndex(segment)
		found, failed := false, false
		for _, match := range codeToken.FindAllStringSubmatchIndex(segment, -1) {
			isExclusion := exclusion || (keyword != nil && match[0] > keyword[0])
			hasFrom := match[2] >= 0
			firsts := splitRun(segment[match[6]:match[7]])
			if match[4] >= 0 {
				groupMode, groupFrom = true, hasFrom || groups
			} else if len(firsts[0]) >= 4 {
				groupMode, groupFrom = groups, groups
			}
			if groupMode && groupFrom {
				hasFrom = true
			}
			var lasts []string
			if match[10] >= 0 {
				lasts = splitRun(segment[match[10]:match[11]])
			}
			refs, ok := tokenCodes(firsts, lasts, groupMode || (hasFrom && len(firsts[0]) == 2), hasFrom)
			if !ok {
				failed = true
				continue
			}
			for _, ref := range refs {
				ref.exclusion = isExclusion
				codes = append(codes, ref)
			}
			found = true
		}
		if failed || (!found && strings.ContainsAny(segment, "0123456789") && !looksLikeNotCode(segment)) {
			unrecognized = append(unrecognized, segment)
		}
		open += strings.Count(segment, "(") - strings.Count(segment, ")")
		if keyword != nil && open > 0 {
			exclusion = true
		}
		if open <= 0 {
			exclusion, open = false, 0
		}
	}
	return codes, unrecognized
}

// codeTail — строка начинается с хвоста кода («30 000 0», «000 0)»), а не с новой позиции из четырёх цифр.
var codeTail = regexp.MustCompile(`^(?:\d{1,3}|\d{5,})(?:\D|$)`)

// joinBrokenCodes — код, разорванный переводом строки в ячейке («1211 (кроме 1211 / 30 000 0, 1211 40 /
// 000 0)»), склеивается; строка с новой позицией остаётся отдельной (её «из» не переходит на соседей).
func joinBrokenCodes(text string) string {
	lines := strings.Split(text, "\n")
	joined := []string{}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if len(joined) > 0 && codeTail.MatchString(line) && strings.ContainsAny(joined[len(joined)-1], "0123456789") {
			joined[len(joined)-1] += " " + line
			continue
		}
		joined = append(joined, line)
	}
	return strings.Join(joined, "\n")
}

// splitRun — «8418 10 200 1 8418 10 800 1» → два кода: новый код начинается с группы из четырёх цифр (в коде
// ТН ВЭД после четырёх идут группы 2, 3, 1); «7113 11000 0» — один код. Группы по две цифры — каждая своя.
func splitRun(run string) []string {
	fields := strings.Fields(run)
	allPairs := true
	for _, field := range fields {
		allPairs = allPairs && len(field) == 2
	}
	if allPairs {
		return fields
	}
	// Код начинается с позиции из четырёх цифр (не на «00»: «7806 0010 00» — один код); «1 500», «1 000» —
	// числа с разделителем тысяч, а не коды: первая группа из 1 или 3 цифр даёт заведомо неверный «код»; код
	// вразрядку («9 0 2 0 0 0 000 0») — одиночные цифры продолжают его.
	var codes []string
	current := ""
	for _, field := range fields {
		if current != "" && ((len(field) == 4 && !strings.HasPrefix(field, "00")) || len(current)+len(field) > 10 || ((len(current) == 1 || len(current) == 3) && len(field) != 1)) {
			codes = append(codes, current)
			current = ""
		}
		current += field
	}
	return append(codes, current)
}

// tokenCodes — коды токена: отдельные коды и диапазон между последним кодом до тире и первым после.
func tokenCodes(firsts, lasts []string, groupMode, partial bool) ([]codeRef, bool) {
	var refs []codeRef
	add := func(prefix string, rangePartial bool) bool {
		if !validCode(prefix, groupMode) {
			return false
		}
		refs = append(refs, codeRef{prefix: prefix, partial: partial || rangePartial})
		return true
	}
	for index, code := range firsts {
		if index == len(firsts)-1 && len(lasts) > 0 {
			break
		}
		if !add(code, false) {
			return nil, false
		}
	}
	if len(lasts) == 0 {
		return refs, true
	}
	from, to := firsts[len(firsts)-1], lasts[0]
	expanded, rangePartial, ok := expandRange(from, to, groupMode)
	if !ok {
		return nil, false
	}
	for _, code := range expanded {
		if !add(code, rangePartial) {
			return nil, false
		}
	}
	for _, code := range lasts[1:] {
		if !add(code, false) {
			return nil, false
		}
	}
	return refs, true
}

func validCode(code string, groupMode bool) bool {
	switch len(code) {
	case 2:
		return groupMode
	case 4, 6, 8, 9, 10:
		return true
	}
	return false
}

// expandRange — диапазон: группы и позиции («34–36», «8701–8705») раскрываются; длинные коды с разными
// позициями — диапазоном позиций, с одной позицией — общим началом кодов («2008 20 510 0 – 2008 20 900 0» →
// 200820). Сведённые диапазоны шире исходного — помечаются partial (решает под-агент по цитате).
func expandRange(from, to string, groupMode bool) ([]string, bool, bool) {
	if len(from) == len(to) && (len(from) == 2 || len(from) == 4) {
		codes, ok := numberRange(from, to)
		return codes, false, ok && validCode(from, groupMode)
	}
	if len(from) < 4 || len(to) < 4 {
		return nil, false, false
	}
	if from[:4] != to[:4] {
		codes, ok := numberRange(from[:4], to[:4])
		return codes, true, ok
	}
	common := 4
	for common < len(from) && common < len(to) && from[common] == to[common] {
		common++
	}
	for common > 4 && !validCode(from[:common], false) {
		common--
	}
	return []string{from[:common]}, true, true
}

func numberRange(from, to string) ([]string, bool) {
	start, _ := strconv.Atoi(from)
	end, _ := strconv.Atoi(to)
	if end < start || end-start > 100 {
		return nil, false
	}
	var codes []string
	for value := start; value <= end; value++ {
		code := strconv.Itoa(value)
		for len(code) < len(from) {
			code = "0" + code
		}
		codes = append(codes, code)
	}
	return codes, true
}

// looksLikeNotCode — цифры, которые не коды: даты, номера решений, проценты, единицы измерения.
func looksLikeNotCode(segment string) bool {
	lower := strings.ToLower(segment)
	for _, word := range []string{"№", "решени", "г.", "год", "%", "мм", "кг", " л", "мг", "ст.", "статьи", "пункт", "приложени"} {
		if strings.Contains(lower, word) {
			return true
		}
	}
	return false
}
