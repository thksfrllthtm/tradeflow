package legalacts

import (
	"context"
	_ "embed"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// estimatedGrace — мера с расчётной конечной датой (запрет «на шесть месяцев») ещё столько дней после неё
// показывается как «возможно — проверить продление», потом выпадает.
const estimatedGrace = 14 * 24 * time.Hour

// Статусы совпадения.
const (
	StatusActive   = "действует"
	StatusUpcoming = "вступает"
	StatusExtended = "проверить продление"
)

// Match — позиция перечня, в которую попадает код.
type Match struct {
	repository.LocalMeasure
	Status string
	// Deeper — позиция уже кода запроса (код запроса неполный): решает полный код.
	Deeper bool
	// Except — исключения позиции, глубже кода запроса («кроме 8517 62 000 9»): проверить по полному коду.
	Except []string
	Issuer *Issuer
}

// Lookup — позиции действующих (одобренных) редакций перечней по коду (2–10 знаков) на дату: префиксы кода,
// исключения, сроки. Перечни watch и export не участвуют.
func Lookup(ctx context.Context, repo *repository.Repository, code string, date time.Time) ([]Match, error) {
	code = digitsOnly(code)
	rows, err := repo.LocalMeasures(ctx, codePrefixes(code), code)
	if err != nil {
		return nil, err
	}
	return selectMatches(rows, code, date), nil
}

// codePrefixes — начала кода длиной 2, 4, 6, 8, 9, 10 (не длиннее кода).
func codePrefixes(code string) []string {
	var prefixes []string
	for _, length := range []int{2, 4, 6, 8, 9, 10} {
		if len(code) >= length {
			prefixes = append(prefixes, code[:length])
		}
	}
	return prefixes
}

// selectMatches — совпадения из строк базы: исключение («кроме») с более длинным началом снимает общую
// позицию той же редакции; сроки на дату (вступает — показывается со статусом, истёк — нет, расчётный срок —
// ещё estimatedGrace).
func selectMatches(rows []repository.LocalMeasure, code string, date time.Time) []Match {
	type key struct{ revision int64 }
	exclusions := map[key][]string{}
	for _, row := range rows {
		if row.IsExclusion {
			exclusions[key{row.RevisionID}] = append(exclusions[key{row.RevisionID}], row.CodePrefix)
		}
	}
	var matches []Match
	for _, row := range rows {
		if row.IsExclusion {
			continue
		}
		match := Match{LocalMeasure: row, Deeper: len(row.CodePrefix) > len(code), Issuer: issuerFor(row.RegistryID, row.SectionRef)}
		removed := false
		for _, excluded := range exclusions[key{row.RevisionID}] {
			if len(excluded) <= len(row.CodePrefix) || !strings.HasPrefix(excluded, row.CodePrefix) {
				continue
			}
			if strings.HasPrefix(code, excluded) {
				removed = true
				break
			}
			if strings.HasPrefix(excluded, code) {
				match.Except = append(match.Except, excluded)
			}
		}
		if removed {
			continue
		}
		switch {
		case row.ValidFrom != nil && date.Before(*row.ValidFrom):
			match.Status = StatusUpcoming
		case row.ValidTo != nil && date.After(*row.ValidTo):
			if !row.ValidToEstimated || date.After(row.ValidTo.Add(estimatedGrace)) {
				continue
			}
			match.Status = StatusExtended
		default:
			match.Status = StatusActive
		}
		matches = append(matches, match)
	}
	sort.SliceStable(matches, func(a, b int) bool {
		if matches[a].RegistryID != matches[b].RegistryID {
			return matches[a].RegistryID < matches[b].RegistryID
		}
		return matches[a].ID < matches[b].ID
	})
	return matches
}

// Issuer — кто выдаёт документ по разделу перечня (issuers.json).
type Issuer struct {
	Section  string `json:"section"`
	Issuer   string `json:"issuer"`
	Document string `json:"document"`
	Basis    string `json:"basis"`
}

//go:embed issuers.json
var issuersJSON []byte

var issuers = func() map[string][]Issuer {
	var data map[string]json.RawMessage
	if err := json.Unmarshal(issuersJSON, &data); err != nil {
		panic("legalacts: issuers.json: " + err.Error())
	}
	result := map[string][]Issuer{}
	for registryID, raw := range data {
		if strings.HasPrefix(registryID, "_") {
			continue
		}
		var list []Issuer
		if err := json.Unmarshal(raw, &list); err != nil {
			panic("legalacts: issuers.json, " + registryID + ": " + err.Error())
		}
		result[registryID] = list
	}
	return result
}()

// issuerFor — орган по разделу: самое длинное совпадающее начало section_ref.
func issuerFor(registryID, section string) *Issuer {
	var best *Issuer
	for index, issuer := range issuers[registryID] {
		if strings.HasPrefix(section, issuer.Section) && (best == nil || len(issuer.Section) > len(best.Section)) {
			best = &issuers[registryID][index]
		}
	}
	return best
}

func digitsOnly(value string) string {
	var builder strings.Builder
	for _, r := range value {
		if r >= '0' && r <= '9' {
			builder.WriteRune(r)
		}
	}
	return builder.String()
}
