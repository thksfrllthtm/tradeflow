package legalacts

import (
	"reflect"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

func TestCodePrefixes(t *testing.T) {
	if got := codePrefixes("8517620009"); !reflect.DeepEqual(got, []string{"85", "8517", "851762", "85176200", "851762000", "8517620009"}) {
		t.Errorf("full code: %v", got)
	}
	if got := codePrefixes("080810"); !reflect.DeepEqual(got, []string{"08", "0808", "080810"}) {
		t.Errorf("short code: %v", got)
	}
}

func day(value string) *time.Time {
	parsed, _ := time.Parse("2006-01-02", value)
	return &parsed
}

func measure(id, revision int64, registry, prefix string, partial, exclusion bool) repository.LocalMeasure {
	row := repository.LocalMeasure{RegistryID: registry}
	row.ID, row.RevisionID, row.CodePrefix, row.IsPartial, row.IsExclusion = id, revision, prefix, partial, exclusion
	return row
}

// Префиксы и «из»; «кроме» с более длинным началом снимает общую позицию той же редакции, если код внутри
// исключения, а при неполном коде — остаётся с пометкой; исключение чужой редакции не действует.
func TestSelectMatchesExclusions(t *testing.T) {
	rows := []repository.LocalMeasure{
		measure(1, 10, "kts-318", "1211", false, false),
		measure(2, 10, "kts-318", "1211300000", false, true),
		measure(3, 20, "tr-x", "1211", true, false),
	}
	now := time.Date(2026, 11, 9, 0, 0, 0, 0, time.UTC)
	matches := selectMatches(rows, "1211300000", now)
	if len(matches) != 1 || matches[0].RegistryID != "tr-x" || !matches[0].IsPartial {
		t.Fatalf("исключение должно снять 1211 в КТС 318: %+v", matches)
	}
	matches = selectMatches(rows, "1211900000", now)
	if len(matches) != 2 {
		t.Fatalf("код вне исключения: %+v", matches)
	}
	matches = selectMatches(rows, "1211", now)
	if len(matches) != 2 || !reflect.DeepEqual(matches[0].Except, []string{"1211300000"}) {
		t.Fatalf("неполный код — позиция с пометкой «кроме»: %+v", matches)
	}
	// Строка глубже неполного кода — Deeper.
	deeper := selectMatches([]repository.LocalMeasure{measure(4, 30, "tr-030", "2710198200", false, false)}, "27101982", now)
	if len(deeper) != 1 || !deeper[0].Deeper {
		t.Fatalf("deeper: %+v", deeper)
	}
}

// Сроки на дату: вступает — со статусом, истёк — нет, расчётный срок — ещё 14 дней «проверить продление».
func TestSelectMatchesDates(t *testing.T) {
	upcoming := measure(1, 1, "kz-marking-199", "2202910000", false, false)
	upcoming.ValidFrom = day("2027-01-01")
	active := measure(2, 1, "kz-marking-199", "2202910000", false, false)
	active.ValidFrom = day("2026-02-01")
	expired := measure(3, 2, "kz-ban-apples-326", "2202910000", false, false)
	expired.ValidFrom, expired.ValidTo = day("2026-09-03"), day("2026-10-31")
	estimated := measure(4, 3, "kz-ban-wheat-273", "2202910000", false, false)
	estimated.ValidFrom, estimated.ValidTo, estimated.ValidToEstimated = day("2026-07-27"), day("2027-01-26"), true
	rows := []repository.LocalMeasure{upcoming, active, expired, estimated}

	statuses := func(date string) map[int64]string {
		result := map[int64]string{}
		for _, match := range selectMatches(rows, "2202910000", *day(date)) {
			result[match.ID] = match.Status
		}
		return result
	}
	if got := statuses("2026-11-09"); !reflect.DeepEqual(got, map[int64]string{1: StatusUpcoming, 2: StatusActive, 4: StatusActive}) {
		t.Errorf("09.11.2026: %v", got)
	}
	if got := statuses("2027-02-05"); !reflect.DeepEqual(got, map[int64]string{1: StatusActive, 2: StatusActive, 4: StatusExtended}) {
		t.Errorf("05.02.2027 (расчётный срок + 10 дней): %v", got)
	}
	if got := statuses("2027-02-10"); !reflect.DeepEqual(got, map[int64]string{1: StatusActive, 2: StatusActive}) {
		t.Errorf("10.02.2027 (расчётный срок + 15 дней): %v", got)
	}
}

// Орган — по самому длинному совпадающему началу раздела Решения № 30.
func TestIssuerFor(t *testing.T) {
	if issuer := issuerFor("eec-30", "2.13. Ядовитые вещества, не являющиеся прекурсорами, п. 5"); issuer == nil || issuer.Issuer != "МПС" {
		t.Errorf("2.13: %+v", issuer)
	}
	if issuer := issuerFor("eec-30", "2.1. Озоноразрушающие вещества"); issuer == nil || issuer.Section != "2.1." {
		t.Errorf("2.1 не должен совпасть с 2.13: %+v", issuer)
	}
	if issuerFor("eec-30", "1.2. Опасные отходы, запрещенные к ввозу") != nil || issuerFor("tr-010", "2.13.") != nil {
		t.Error("запрет и другие акты — без органа")
	}
}
