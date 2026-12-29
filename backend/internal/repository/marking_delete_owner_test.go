package repository

import (
	"errors"
	"slices"
	"testing"
)

// Заказ удаляет его автор (by) или администратор (by = 0), вместе с кодами. Автор другой — заказ успели передать — или
// неизвестен: ErrMarkingOwnerChanged, заказ и коды целы; коды в передаче логисту — ErrMarkingCodesShipped и автору, заказа нет —
// ErrNotFound.
func TestDeleteMarkingFileOwner(t *testing.T) {
	f := newShipmentsFixture(t)
	author, heir := f.user("author", "Автор", RoleImporter).ID, f.user("heir", "Новый", RoleImporter).ID
	client, cargo := f.user("client", "", RoleClient).ID, f.user("cargo", "", RoleCargo).ID
	codes := func(o shipOrder) []string {
		t.Helper()
		var out []string
		if err := f.repo.db.Raw("SELECT code FROM marking_codes WHERE file_id = ? ORDER BY id", o.ID).Scan(&out).Error; err != nil {
			t.Fatal(err)
		}
		return out
	}
	remove := func(name string, o shipOrder, by int64, want error) {
		t.Helper()
		before, err := f.repo.MarkingFile(f.ctx, o.ID)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if err := f.guarded(func() error { return f.repo.DeleteMarkingFile(f.ctx, o.ID, by) }); !errors.Is(err, want) {
			t.Errorf("%s: %v, ждали %v", name, err, want)
		}
		after, err := f.repo.MarkingFile(f.ctx, o.ID)
		if want == nil {
			if !errors.Is(err, ErrNotFound) || len(codes(o)) != 0 {
				t.Errorf("%s: заказ или коды остались: %v, коды %v", name, err, codes(o))
			}
			return
		}
		if err != nil || !sameUser(after.CreatedBy, before.CreatedBy) || !after.UpdatedAt.Equal(before.UpdatedAt) ||
			!slices.Equal(codes(o), slices.Concat(o.codes[5], o.codes[6])) {
			t.Errorf("%s: заказ %v, автор %v → %v, коды %v", name, err, before.CreatedBy, after.CreatedBy, codes(o))
		}
	}
	order := func() shipOrder { return f.order(author, true, map[int]int{5: 2, 6: 1}) }

	remove("автор", order(), author, nil)
	remove("администратор", order(), 0, nil)
	o := order()
	remove("не автор", o, heir, ErrMarkingOwnerChanged)
	if err := f.repo.TransferMarkingFile(f.ctx, o.ID, heir); err != nil {
		t.Fatal(err)
	}
	remove("прежний автор после передачи", o, author, ErrMarkingOwnerChanged)
	remove("новый автор", o, heir, nil)

	unknown := order()
	if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", unknown.ID).UpdateColumn("created_by", nil).Error; err != nil {
		t.Fatal(err)
	}
	remove("автор неизвестен", unknown, author, ErrMarkingOwnerChanged)
	remove("автор неизвестен, администратор", unknown, 0, nil)

	shipped := order()
	f.setClient(shipped.ID, client)
	f.ship(client, cargo, item(shipped.ID, 5, 1))
	remove("коды в передаче, автор", shipped, author, ErrMarkingCodesShipped)
	remove("коды в передаче, не автор", shipped, heir, ErrMarkingOwnerChanged)

	for name, by := range map[string]int64{"автор": author, "администратор": 0} {
		for what, id := range map[string]int64{"заказа нет": -1, "уже удалён": o.ID} {
			if err := f.repo.DeleteMarkingFile(f.ctx, id, by); !errors.Is(err, ErrNotFound) {
				t.Errorf("%s, %s: %v", what, name, err)
			}
		}
	}
}

// sameUser — один и тот же сотрудник (nil — неизвестен).
func sameUser(a, b *int64) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }
