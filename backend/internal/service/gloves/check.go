package gloves

import (
	"fmt"
	"slices"
	"strings"

	"github.com/shopspring/decimal"
)

// checkGroups — группы файла вагона в порядке предупреждений.
var checkGroups = []struct {
	group Group
	name  string
}{{GroupCoated, "挂胶手套"}, {GroupCotton, "线手套"}, {GroupRubber, "乳胶手套"}, {GroupLeather, "电焊手套"}}

type sums struct{ places, pairs, gross decimal.Decimal }

func (s sums) add(places, pairs, gross decimal.Decimal) sums {
	return sums{s.places.Add(places), s.pairs.Add(pairs), s.gross.Add(gross)}
}

// diff — расхождения сумм строк партии и файла вагона; title — начало фразы с местом для «мест», «пар», «кг брутто».
func (s sums) diff(title string, wagon sums) []string {
	var out []string
	for _, pair := range []struct {
		what       string
		ours, from decimal.Decimal
	}{{"мест", s.places, wagon.places}, {"пар", s.pairs, wagon.pairs}, {"кг брутто", s.gross, wagon.gross}} {
		if !pair.ours.Equal(pair.from) {
			out = append(out, fmt.Sprintf(title+" в файле поставщика %s, в файле вагона %s", pair.what, pair.ours, pair.from))
		}
	}
	return out
}

// checkNumbers — числа строк и вагона приходят из запроса: с огромной степенью их нельзя складывать.
func checkNumbers(rows []CheckRow, wagon Wagon) error {
	lines := wagon.Lines
	if wagon.Total != nil {
		lines = append(slices.Clone(lines), *wagon.Total)
	}
	for _, row := range rows {
		if !sane(row.Places) || !sane(row.Pairs) || !sane(row.GrossKg) {
			return invalid("rows", "Проверьте строки партии")
		}
	}
	for _, line := range lines {
		if !sane(line.Places) || !sane(line.Pairs) || !sane(line.GrossKg) {
			return invalid("wagon", "Проверьте строки партии")
		}
	}
	return nil
}

// Check сверяет строки партии с файлом вагона и возвращает готовые предупреждения. Работу они не останавливают.
func Check(rows []CheckRow, wagon Wagon) ([]string, error) {
	if err := checkNumbers(rows, wagon); err != nil {
		return nil, err
	}
	warnings := []string{}
	var ours, theirs sums
	oursBy, theirsBy := map[Group]sums{}, map[Group]sums{}
	var unknownCodes, unknownLines []string
	unknownCount := map[string]int{}
	noCode := 0
	for _, row := range rows {
		ours = ours.add(row.Places, row.Pairs, row.GrossKg)
		code := strings.TrimSpace(row.Code)
		group := GroupOfCode(code)
		switch {
		case code == "":
			noCode++
		case group == "":
			if unknownCount[code] == 0 {
				unknownCodes = append(unknownCodes, code)
			}
			unknownCount[code]++
		default:
			oursBy[group] = oursBy[group].add(row.Places, row.Pairs, row.GrossKg)
		}
	}
	for _, line := range wagon.Lines {
		theirs = theirs.add(line.Places, line.Pairs, line.GrossKg)
		if line.Group == "" {
			unknownLines = append(unknownLines, line.Name)
			continue
		}
		theirsBy[line.Group] = theirsBy[line.Group].add(line.Places, line.Pairs, line.GrossKg)
	}
	if wagon.Total != nil {
		theirs = sums{wagon.Total.Places, wagon.Total.Pairs, wagon.Total.GrossKg}
	}

	warnings = append(warnings, ours.diff("Итого %s:", theirs)...)
	for _, known := range checkGroups {
		// Группы нет ни там, ни там — суммы нулевые и равны.
		warnings = append(warnings, oursBy[known.group].diff("Группа "+known.name+": %s", theirsBy[known.group])...)
	}
	for _, code := range unknownCodes {
		warnings = append(warnings, fmt.Sprintf("Код %s не относится ни к одной группе файла вагона (строк: %d)", code, unknownCount[code]))
	}
	if noCode > 0 {
		word := "строк"
		if noCode%10 == 1 && noCode%100 != 11 {
			word = "строки"
		}
		warnings = append(warnings, fmt.Sprintf("У %d %s не выбран код — сверка по группам неполная", noCode, word))
	}
	for _, name := range unknownLines {
		warnings = append(warnings, fmt.Sprintf("Группа «%s» файла вагона не распознана", name))
	}
	return warnings, nil
}
