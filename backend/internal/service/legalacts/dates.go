package legalacts

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// datePhase — этап введения меры: с какой даты и для чего («разлитых в кеги»).
type datePhase struct {
	from      time.Time
	condition string
}

var (
	russianDate = `(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)\s+(\d{4})`
	// phaseAtEnd — «разлитых в кеги, произведенных с 1 февраля 2026 года, — с 1 февраля 2026 года;»
	phaseAtEnd = regexp.MustCompile(`^(.*?)[,\s]*[—–-]\s*с\s+` + russianDate + `\s*(?:года|г\.)?[;.,]?\s*$`)
	// phaseAtStart — «С 1 октября 2020 года обязательная маркировка в отношении…»
	phaseAtStart = regexp.MustCompile(`(?i)^с\s+` + russianDate + `\s*(?:года|г\.)?\s*(.*)$`)
	// producedFrom — «, произведенных с 1 февраля 2026 года» — дата производства, не условие этапа.
	producedFrom = regexp.MustCompile(`,?\s*произведенн\S*\s+с\s+` + russianDate + `\s*(?:года|г\.)?`)
)

// datePhases — этапы из ячейки «Дата введения»: строка «… — с <дата>» или строка, начинающаяся с «С <дата>».
// Строки без даты («обязательная маркировка в отношении пива и пивных напитков:») — общее начало условий.
func datePhases(text string) []datePhase {
	var phases []datePhase
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if match := phaseAtEnd.FindStringSubmatch(line); match != nil {
			if date, ok := russianDay(match[2], match[3], match[4]); ok {
				condition := strings.TrimSpace(strings.Trim(producedFrom.ReplaceAllString(match[1], ""), ",;: "))
				phases = append(phases, datePhase{from: date, condition: condition})
				continue
			}
		}
		if match := phaseAtStart.FindStringSubmatch(line); match != nil {
			if date, ok := russianDay(match[1], match[2], match[3]); ok {
				phases = append(phases, datePhase{from: date, condition: truncateRunes(strings.TrimSpace(match[4]), 200)})
			}
		}
	}
	return phases
}

var monthNumbers = map[string]time.Month{
	"января": 1, "февраля": 2, "марта": 3, "апреля": 4, "мая": 5, "июня": 6,
	"июля": 7, "августа": 8, "сентября": 9, "октября": 10, "ноября": 11, "декабря": 12,
}

func russianDay(day, month, year string) (time.Time, bool) {
	d, errDay := strconv.Atoi(day)
	y, errYear := strconv.Atoi(year)
	m, ok := monthNumbers[month]
	if errDay != nil || errYear != nil || !ok || d < 1 || d > 31 {
		return time.Time{}, false
	}
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC), true
}
