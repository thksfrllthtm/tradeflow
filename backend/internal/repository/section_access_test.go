package repository

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"testing"

	"gorm.io/gorm"
)

// Базовый доступ по роли — как до записей администратора.
func TestRoleSectionMatchesRoles(t *testing.T) {
	roles := []string{RoleAdmin, RoleInvoicer, RoleTranslator, RoleBroker, RoleAccountant, RoleImporter, RoleModerator, RoleClient, RoleCargo, RoleSupplier}
	open := map[string][]string{
		SectionEstimates:   {RoleAdmin, RoleInvoicer, RoleBroker, RoleModerator},
		SectionUtilFee:     {RoleAdmin, RoleInvoicer, RoleTranslator, RoleBroker, RoleAccountant, RoleModerator},
		SectionCeramics:    {RoleAdmin, RoleInvoicer, RoleModerator},
		SectionExportCheck: {RoleAdmin, RoleInvoicer, RoleTranslator, RoleModerator},
		SectionTranslator:  {RoleAdmin, RoleTranslator},
		SectionNCT:         {RoleAdmin, RoleAccountant},
	}
	for _, section := range Sections {
		for _, role := range roles {
			want := false
			for _, r := range open[section] {
				want = want || r == role
			}
			if got := RoleSection(role, section); got != want {
				t.Errorf("RoleSection(%s, %s) = %v, ожидалось %v", role, section, got, want)
			}
		}
	}
	if RoleSection(RoleAdmin, "marking") {
		t.Error("неизвестный раздел открыт")
	}
}

func TestUserCanAppliesAccessOverRole(t *testing.T) {
	for _, tc := range []struct {
		role    string
		access  SectionAccess
		section string
		want    bool
	}{
		{RoleImporter, nil, SectionEstimates, false},
		{RoleImporter, SectionAccess{SectionEstimates: true}, SectionEstimates, true},
		{RoleInvoicer, SectionAccess{SectionEstimates: false}, SectionEstimates, false},
		{RoleInvoicer, SectionAccess{SectionCeramics: false}, SectionEstimates, true},
		{RoleAdmin, SectionAccess{SectionEstimates: false}, SectionEstimates, true},
		{RoleClient, SectionAccess{SectionEstimates: true}, SectionEstimates, false},
		{RoleCargo, SectionAccess{SectionUtilFee: true}, SectionUtilFee, false},
		{RoleSupplier, SectionAccess{SectionEstimates: true}, SectionEstimates, false},
		{RoleTranslator, SectionAccess{SectionTranslator: false}, SectionTranslator, false},
		{RoleInvoicer, SectionAccess{"marking": true}, "marking", false},
	} {
		if got := (User{Role: tc.role, Access: tc.access}).Can(tc.section); got != tc.want {
			t.Errorf("%s %v Can(%s) = %v, ожидалось %v", tc.role, tc.access, tc.section, got, tc.want)
		}
	}
}

func TestNormalizeAccess(t *testing.T) {
	got, err := NormalizeAccess(RoleInvoicer, SectionAccess{SectionEstimates: true, SectionCeramics: false, SectionNCT: true})
	if err != nil || !maps.Equal(got, SectionAccess{SectionCeramics: false, SectionNCT: true}) {
		t.Fatalf("совпавшие с ролью записи убираются: %v %v", got, err)
	}
	if _, err := NormalizeAccess(RoleInvoicer, SectionAccess{"marking": true}); err == nil {
		t.Fatal("неизвестный раздел должен быть ошибкой")
	}
	for _, role := range []string{RoleAdmin, RoleClient, RoleCargo, RoleSupplier} {
		if got, err := NormalizeAccess(role, SectionAccess{SectionEstimates: true, SectionNCT: false}); err != nil || got == nil || len(got) != 0 {
			t.Errorf("%s: записей нет, получено %v %v", role, got, err)
		}
	}
	if got, err := NormalizeAccess(RoleBroker, nil); err != nil || got == nil {
		t.Fatalf("пустые записи — пустая карта, не nil: %v %v", got, err)
	}
}

// Пустые записи в БД и в ответе — {}, не null; из БД читаются обратно.
func TestSectionAccessEncoding(t *testing.T) {
	if value, err := SectionAccess(nil).Value(); err != nil || value != "{}" {
		t.Fatalf("Value(nil) = %v %v", value, err)
	}
	if text, err := json.Marshal(struct{ A SectionAccess }{}); err != nil || string(text) != `{"A":{}}` {
		t.Fatalf("MarshalJSON(nil) = %s %v", text, err)
	}
	var access SectionAccess
	if err := access.Scan([]byte(`{"estimates":true}`)); err != nil || !access[SectionEstimates] {
		t.Fatalf("Scan: %v %v", access, err)
	}
	if err := access.Scan(nil); err != nil || access == nil || len(access) != 0 {
		t.Fatalf("Scan(nil): %v %v", access, err)
	}
}

func TestCreateUserWritesEmptyAccess(t *testing.T) {
	repo, recorder := dryRunRepository(t)
	repo.db = repo.db.Session(&gorm.Session{SkipDefaultTransaction: true})
	if _, err := repo.CreateUserWithRole(context.Background(), "a@test", "hash", "Имя", RoleInvoicer); err != nil && !errors.Is(err, gorm.ErrDryRunModeUnsupported) {
		t.Fatal(err)
	}
	if len(recorder.sql) != 1 || !strings.Contains(recorder.sql[0], `"section_access"`) || !strings.Contains(recorder.sql[0], `'{}'`) {
		t.Fatalf("создание пишет section_access = '{}': %v", recorder.sql)
	}
	// Изменение из EmployeeService.Update (changes["section_access"]) уходит в БД объектом JSON.
	repo.db.Model(&User{}).Where("id = ?", 1).Updates(map[string]any{"section_access": SectionAccess{SectionNCT: true}})
	if len(recorder.sql) != 2 || !strings.Contains(recorder.sql[1], `"section_access"='{"nct":true}'`) {
		t.Fatalf("изменение пишет объект JSON: %v", recorder.sql)
	}
}
