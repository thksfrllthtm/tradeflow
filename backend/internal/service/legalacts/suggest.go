package legalacts

// Новый код для кода прошлой редакции ТН ВЭД в перечне. Официальный справочник соответствия кодов ЕЭК
// (Решение Коллегии № 113 от 15.08.2023) в открытом доступе не опубликован, поэтому кандидаты предлагаются
// из двух источников и только как предложение: (1) текущая номенклатура — действующие коды с самым длинным
// общим началом со старым кодом (не короче субпозиции, 6 знаков); (2) если исчезла сама субпозиция —
// корреляция ВТамО (UNSD) между изданиями ГС. Применяет администратор: при 1→N нужен выбор по описанию.

import (
	_ "embed"
	"sort"
	"strings"
)

// maxSuggestions — больше кандидатов не предлагается (дальше выбор — по описанию в акте).
const maxSuggestions = 8

//go:embed hs_correlation.tsv
var hsCorrelationTSV string

type hsCorrelation struct {
	edition string
	codes   []string
}

var hsCorrelations = func() map[string]hsCorrelation {
	result := map[string]hsCorrelation{}
	for _, line := range strings.Split(hsCorrelationTSV, "\n") {
		fields := strings.Split(strings.TrimSpace(line), "\t")
		if len(fields) != 3 || strings.HasPrefix(fields[0], "#") {
			continue
		}
		result[fields[0]] = hsCorrelation{edition: fields[1], codes: strings.Split(fields[2], ",")}
	}
	return result
}()

// suggestCodes — кандидаты нового кода и откуда они ("" — кандидатов нет). current — коды текущей номенклатуры
// по порядку.
func suggestCodes(old string, current []string) ([]string, string) {
	if len(old) >= 6 {
		for length := len(old) - 1; length >= 6; length-- {
			if codes := withPrefix(current, old[:length]); len(codes) > 0 {
				return limit(codes), "номенклатура: действующие коды с тем же началом " + formatPrefix(old[:length])
			}
		}
	}
	if len(old) >= 6 {
		if correlation, ok := hsCorrelations[old[:6]]; ok {
			// Корреляция n:n уводит части в чужие позиции (8524, 8549): если есть субпозиции той же позиции —
			// только они.
			codes := withSameHeading(correlation.codes, old[:4])
			return limit(codes), "корреляция ВТамО HS" + correlation.edition + "→HS2022 для субпозиции " + formatPrefix(old[:6])
		}
	}
	return nil, ""
}

func withPrefix(sorted []string, prefix string) []string {
	start := sort.SearchStrings(sorted, prefix)
	var codes []string
	for index := start; index < len(sorted) && strings.HasPrefix(sorted[index], prefix); index++ {
		codes = append(codes, sorted[index])
	}
	return codes
}

func limit(codes []string) []string {
	if len(codes) > maxSuggestions {
		return codes[:maxSuggestions]
	}
	return codes
}

// formatPrefix — «84152000» → «8415 20 00».
func formatPrefix(code string) string {
	var parts []string
	start := 0
	for _, end := range []int{4, 6, 9, 10} {
		if len(code) <= start {
			break
		}
		parts = append(parts, code[start:min(end, len(code))])
		start = end
	}
	return strings.Join(parts, " ")
}

func withSameHeading(codes []string, heading string) []string {
	var same []string
	for _, code := range codes {
		if strings.HasPrefix(code, heading) {
			same = append(same, code)
		}
	}
	if len(same) == 0 {
		return codes
	}
	return same
}
