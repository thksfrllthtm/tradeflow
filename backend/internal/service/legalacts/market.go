package legalacts

// Регламенты без таможенного перечня (ТР ТС 021/2011 и др.): по Порядку, утв. Решением Совета ЕЭК № 130, при
// таможенном оформлении документ об оценке соответствия по ним не подтверждается, но для обращения на рынке
// регламент действует. Какие коды ТН ВЭД попадают в область применения — market_regulations.json (правится
// руками; начальное заполнение — по тексту регламентов, status «proposed» до проверки владельцем).

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

// MarketRegulation — регламент без таможенного перечня и его область применения в кодах ТН ВЭД.
type MarketRegulation struct {
	ID         string `json:"id"`
	TR         string `json:"tr"`
	Title      string `json:"title"`
	AdiletCode string `json:"adilet_code"`
	ValidFrom  string `json:"valid_from"`
	// NotInForce — не вступил, дата не установлена (ТР ЕАЭС 041/2017, 039/2016).
	NotInForce bool         `json:"not_in_force"`
	ScopeQuote string       `json:"scope_quote"`
	Codes      []MarketCode `json:"codes"`
	// Keywords — регулярные выражения по описанию товара: регламент срабатывает только при совпадении (ТР ТС
	// 012 — «Ex», «взрывозащищённый»); без кодов — по одному описанию.
	Keywords   []string          `json:"keywords"`
	Exclusions []MarketExclusion `json:"exclusions"`
	Status     string            `json:"status"`
	Confidence string            `json:"confidence"`
	Note       string            `json:"note"`
}

type MarketCode struct {
	Code     string `json:"code"`
	FromText bool   `json:"from_text"`
	Basis    string `json:"basis"`
}

type MarketExclusion struct {
	Text  string   `json:"text"`
	Codes []string `json:"codes"`
}

// MarketMatch — регламент, в область применения которого попадает код.
type MarketMatch struct {
	Regulation MarketRegulation
	Code       MarketCode
	// Deeper — позиция области применения уже кода запроса; Upcoming — регламент ещё не вступил.
	Deeper, Upcoming bool
}

//go:embed market_regulations.json
var marketJSON []byte

var marketRegulations = func() []MarketRegulation {
	var data struct {
		Regulations []MarketRegulation `json:"regulations"`
	}
	if err := json.Unmarshal(marketJSON, &data); err != nil {
		panic("legalacts: market_regulations.json: " + err.Error())
	}
	for _, regulation := range data.Regulations {
		for _, pattern := range regulation.Keywords {
			if _, err := regexp.Compile(pattern); err != nil {
				panic("legalacts: market_regulations.json, " + regulation.ID + ": " + err.Error())
			}
		}
	}
	return data.Regulations
}()

// keywordMatch — описание товара совпало с одним из выражений регламента.
func keywordMatch(regulation MarketRegulation, description string) bool {
	for _, pattern := range regulation.Keywords {
		if regexp.MustCompile(pattern).MatchString(description) {
			return true
		}
	}
	return false
}

// MarketMatches — регламенты без таможенного перечня, в область применения которых попадает код (по одному
// совпадению на регламент; исключение области применения снимает регламент). Регламент с keywords — только при
// совпадении описания товара (без кодов — по одному описанию); не вступивший без даты — не срабатывает.
func MarketMatches(code, description string, date time.Time) []MarketMatch {
	code = digitsOnly(code)
	var matches []MarketMatch
	for _, regulation := range marketRegulations {
		if regulation.NotInForce || excludedFromMarket(regulation, code) {
			continue
		}
		if len(regulation.Keywords) > 0 && !keywordMatch(regulation, description) {
			continue
		}
		from, _ := parseDay(regulation.ValidFrom)
		if len(regulation.Codes) == 0 && len(regulation.Keywords) > 0 {
			matches = append(matches, MarketMatch{Regulation: regulation, Upcoming: !from.IsZero() && date.Before(from)})
			continue
		}
		for _, item := range regulation.Codes {
			exact := strings.HasPrefix(code, item.Code)
			if !exact && !strings.HasPrefix(item.Code, code) {
				continue
			}
			matches = append(matches, MarketMatch{Regulation: regulation, Code: item, Deeper: !exact, Upcoming: !from.IsZero() && date.Before(from)})
			break
		}
	}
	return matches
}

func excludedFromMarket(regulation MarketRegulation, code string) bool {
	for _, exclusion := range regulation.Exclusions {
		for _, excluded := range exclusion.Codes {
			if strings.HasPrefix(code, excluded) {
				return true
			}
		}
	}
	return false
}

var regulationNumber = regexp.MustCompile(`\d{3}/\d{4}`)

// MarketRegulationIn — в тексте (мера, акт) назван регламент без таможенного перечня («ТР ТС 021/2011»).
func MarketRegulationIn(text string) bool {
	for _, number := range regulationNumber.FindAllString(text, -1) {
		for _, regulation := range marketRegulations {
			if strings.Contains(regulation.TR, number) {
				return true
			}
		}
	}
	return false
}
