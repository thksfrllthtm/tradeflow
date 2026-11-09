package legalacts

import (
	"encoding/json"
	"fmt"
	"os"
	"time"
)

// RegistryAct — запись реестра docs/acts/acts_registry.json.
type RegistryAct struct {
	ID         string   `json:"id"`
	Group      string   `json:"group"`
	Kind       string   `json:"kind"` // list, rules, law, watch
	Title      string   `json:"title"`
	AdiletCode string   `json:"adilet_code"`
	ExtraCodes []string `json:"extra_codes"`
	Scope      string   `json:"scope"` // import (пусто) или export
	Note       string   `json:"note"`

	MeasureType      string `json:"measure_type"`
	ParseFrom        string `json:"parse_from"`
	ParseTo          string `json:"parse_to"`
	TextCodes        bool   `json:"text_codes"`
	ValidFrom        string `json:"valid_from"`
	ValidTo          string `json:"valid_to"`
	ValidToEstimated bool   `json:"valid_to_estimated"`
}

type Registry struct {
	Acts []RegistryAct `json:"acts"`
}

func LoadRegistry(path string) (Registry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Registry{}, fmt.Errorf("реестр актов: %w", err)
	}
	var registry Registry
	if err := json.Unmarshal(data, &registry); err != nil {
		return Registry{}, fmt.Errorf("реестр актов: %w", err)
	}
	for _, act := range registry.Acts {
		for _, value := range []string{act.ValidFrom, act.ValidTo} {
			if _, err := parseDay(value); err != nil {
				return Registry{}, fmt.Errorf("реестр актов, %s: дата %q: %w", act.ID, value, err)
			}
		}
	}
	return registry, nil
}

// Options — как разбирать основной документ записи.
func (a RegistryAct) Options() ParseOptions {
	return ParseOptions{MeasureType: a.MeasureType, From: a.ParseFrom, To: a.ParseTo, TextCodes: a.TextCodes}
}

// Searchable — записи, перечни которых участвуют в поиске по ввозу: list, не export.
func (a RegistryAct) Searchable() bool {
	return a.Kind == "list" && a.Scope != "export" && a.AdiletCode != ""
}

// parseDay — «2026-07-27»; пусто — нулевая дата.
func parseDay(value string) (time.Time, error) {
	if value == "" {
		return time.Time{}, nil
	}
	return time.Parse("2006-01-02", value)
}
