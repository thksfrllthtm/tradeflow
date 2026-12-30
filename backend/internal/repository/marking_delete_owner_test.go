package repository

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"
)

// Заказ удаляет его автор (by) или администратор (by = 0), вместе с кодами. Автор другой — заказ успели передать — или
// неизвестен: ErrMarkingOwnerChanged, заказ и коды целы; коды в передаче логисту — ErrMarkingCodesShipped и автору, есть
// строка «Коды нанесены» — автору ErrMarkingApplied (коды ещё и в передаче — причиной остаётся она), администратор такой заказ
// удаляет; заказа нет — ErrNotFound.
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
		if err := f.guarded(func() error { return f.repo.DeleteMarkingFile(f.ctx, o.ID, by, by) }); !errors.Is(err, want) {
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
	f.setApplied(shipped.ID, true)
	remove("нанесены и в передаче", shipped, author, ErrMarkingCodesShipped)
	remove("нанесены и в передаче, администратор", shipped, 0, ErrMarkingCodesShipped)

	applied := order()
	f.setApplied(applied.ID, true)
	remove("нанесены, автор", applied, author, ErrMarkingApplied)
	remove("нанесены, не автор", applied, heir, ErrMarkingOwnerChanged)
	f.setApplied(applied.ID, false)
	remove("отметку сняли", applied, author, nil)
	applied = order()
	f.setApplied(applied.ID, true)
	remove("нанесены, администратор", applied, 0, nil)

	for name, by := range map[string]int64{"автор": author, "администратор": 0} {
		for what, id := range map[string]int64{"заказа нет": -1, "уже удалён": o.ID} {
			if err := f.repo.DeleteMarkingFile(f.ctx, id, by, by); !errors.Is(err, ErrNotFound) {
				t.Errorf("%s, %s: %v", what, name, err)
			}
		}
	}
}

// sameUser — один и тот же сотрудник (nil — неизвестен).
func sameUser(a, b *int64) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

// Удаление автором и передача заказа другому импортёру одновременно, двумя соединениями: второй запрос ждёт блокировку
// строки заказа и после фиксации первого видит его итог. Передача первой — удаление прежнего автора
// ErrMarkingOwnerChanged, заказ с кодами цел и у нового автора; удаление первым — передача ErrNotFound, заказа нет.
func TestDeleteMarkingFileRacesTransfer(t *testing.T) {
	f := newCommittedShipmentsFixture(t)
	ctx, cancel := context.WithTimeout(f.ctx, 20*time.Second) // общий предел: ожидающий запрос не переживёт тест
	defer cancel()
	author, heir := f.user("author", "Автор", RoleImporter).ID, f.user("heir", "Новый", RoleImporter).ID
	order := func() shipOrder { return f.order(author, true, map[int]int{5: 2, 6: 1}) }
	transfer := func(repo *Repository, id int64) error { return repo.TransferMarkingFile(ctx, id, heir) }
	remove := func(repo *Repository, id int64) error { return repo.DeleteMarkingFile(ctx, id, author, author) }

	// check — заказ с кодами цел и у нового автора (kept) или удалён вместе с кодами.
	check := func(name string, o shipOrder, kept bool) {
		t.Helper()
		var codes []string
		if err := f.repo.db.Raw("SELECT code FROM marking_codes WHERE file_id = ? ORDER BY id", o.ID).Scan(&codes).Error; err != nil {
			t.Fatal(err)
		}
		var owners []int64 // автор заказа; пусто — заказа нет
		if err := f.repo.db.Raw("SELECT COALESCE(created_by, 0) FROM marking_files WHERE id = ?", o.ID).Scan(&owners).Error; err != nil {
			t.Fatal(err)
		}
		var wantOwners []int64
		var wantCodes []string
		if kept {
			wantOwners, wantCodes = []int64{heir}, slices.Concat(o.codes[5], o.codes[6])
		}
		if !slices.Equal(owners, wantOwners) || !slices.Equal(codes, wantCodes) {
			t.Errorf("%s: автор %v, ждали %v; коды %v, ждали %v", name, owners, wantOwners, codes, wantCodes)
		}
	}

	// queued — first в незафиксированной транзакции, second другим соединением; фиксация — только когда PostgreSQL
	// показал, что запрос second (query — его начало) ждёт блокировку именно этой транзакции. Ответ — ошибка second.
	queued := func(name string, id int64, first, second func(*Repository, int64) error, query string) error {
		t.Helper()
		holder := f.repo.db.WithContext(ctx).Begin()
		if holder.Error != nil {
			t.Fatal(holder.Error)
		}
		defer holder.Rollback()
		var pid int
		if err := holder.Raw("SELECT pg_backend_pid()").Scan(&pid).Error; err != nil {
			t.Fatal(err)
		}
		if err := first(&Repository{db: holder}, id); err != nil {
			t.Fatalf("%s: первый запрос: %v", name, err)
		}
		done := make(chan error, 1)
		go func() { done <- second(f.repo, id) }()
		for waiting := 0; waiting == 0; {
			select {
			case err := <-done:
				t.Fatalf("%s: второй запрос не ждал фиксации первого: %v", name, err)
			case <-time.After(10 * time.Millisecond):
			}
			if err := f.repo.db.WithContext(ctx).Raw(`SELECT count(*) FROM pg_stat_activity
				WHERE wait_event_type = 'Lock' AND ? = ANY(pg_blocking_pids(pid)) AND starts_with(query, ?)`, pid, query).Scan(&waiting).Error; err != nil {
				t.Fatalf("%s: второй запрос не встал в ожидание блокировки: %v", name, err)
			}
		}
		if err := holder.Commit().Error; err != nil {
			t.Fatal(err)
		}
		return <-done
	}

	o := order()
	if err := queued("передача первой", o.ID, transfer, remove, "SELECT COALESCE(u.role, '') FROM marking_files"); !errors.Is(err, ErrMarkingOwnerChanged) {
		t.Errorf("удаление после передачи: %v, ждали %v", err, ErrMarkingOwnerChanged)
	}
	check("передача первой", o, true)

	o = order()
	if err := queued("удаление первым", o.ID, remove, transfer, "SELECT created_by, assignee_id FROM marking_files"); !errors.Is(err, ErrNotFound) {
		t.Errorf("передача после удаления: %v, ждали %v", err, ErrNotFound)
	}
	check("удаление первым", o, false)

	// Порядок не задан: успевает ровно один, третьего исхода нет. В каждом втором раунде удаление стартует чуть позже: первыми
	// бывают оба.
	transferred := 0
	const rounds = 50
	for i := range rounds {
		o := order()
		errs := together(t, func() error { return transfer(f.repo, o.ID) }, func() error {
			if i%2 == 1 {
				time.Sleep(time.Millisecond)
			}
			return remove(f.repo, o.ID)
		})
		switch {
		case errs[0] == nil && errors.Is(errs[1], ErrMarkingOwnerChanged):
			transferred++
			check("одновременно, передан", o, true)
		case errs[1] == nil && errors.Is(errs[0], ErrNotFound):
			check("одновременно, удалён", o, false)
		default:
			t.Fatalf("одновременно: передача %v, удаление %v", errs[0], errs[1])
		}
	}
	t.Logf("одновременно: передан %d, удалён %d", transferred, rounds-transferred)
}
