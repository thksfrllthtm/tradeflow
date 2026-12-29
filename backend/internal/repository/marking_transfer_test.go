package repository

import (
	"encoding/json"
	"errors"
	"reflect"
	"testing"
	"time"
)

// Передача заказа: только собственный заказ импортёра (действующего или отключённого) без закрепления — новый автор,
// остальные столбцы (и updated_at) прежние. Автор не импортёр (и отключённый), неизвестен или сам получатель —
// ErrMarkingOwnerImporter, заказ закреплён — ErrMarkingAssigned, получатель не действующий импортёр —
// ErrMarkingImporterGone, заказа нет — ErrNotFound: ничего не изменено.
func TestTransferMarkingFile(t *testing.T) {
	f := newShipmentsFixture(t)
	heir, other := f.user("heir", "Новый", RoleImporter).ID, f.user("other", "Другой", RoleImporter).ID
	active, gone := f.user("active", "Действующий", RoleImporter).ID, f.user("gone", "Отключённый", RoleImporter).ID
	client, goneClient := f.user("client", "Клиент", RoleClient).ID, f.user("gone-client", "Отключённый клиент", RoleClient).ID
	goneModerator := f.user("gone-moderator", "Отключённый модератор", RoleModerator).ID
	if err := f.repo.db.Model(&User{}).Where("id IN ?", []int64{gone, goneClient, goneModerator}).Update("disabled_at", time.Now()).Error; err != nil {
		t.Fatal(err)
	}
	// row — все столбцы заказа, как в базе: и те, которых нет в MarkingFile.
	row := func(id int64) map[string]any {
		t.Helper()
		var raw string
		if err := f.repo.db.Raw("SELECT to_jsonb(f)::text FROM marking_files f WHERE id = ?", id).Scan(&raw).Error; err != nil {
			t.Fatal(err)
		}
		out := map[string]any{}
		if err := json.Unmarshal([]byte(raw), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	// updated_at — в прошлом: now() базы в транзакции теста одно и то же, его смену иначе не заметить.
	past := time.Now().Add(-24 * time.Hour)
	for _, tc := range []struct {
		name     string
		owner    *int64
		assignee *int64
		sent     int
		want     error
	}{
		{"отключённый импортёр", &gone, nil, 2, nil},
		{"отключённый импортёр, не отправлен", &gone, nil, 0, nil},
		{"отключённый импортёр, закреплён за другим", &gone, &other, 2, ErrMarkingAssigned},
		{"отключённый импортёр, закреплён за новым", &gone, &heir, 2, ErrMarkingAssigned},
		{"действующий импортёр", &active, nil, 2, nil},
		{"действующий импортёр, не отправлен", &active, nil, 0, nil},
		{"действующий импортёр, закреплён", &active, &other, 2, ErrMarkingAssigned},
		{"автор — сам получатель", &heir, nil, 2, ErrMarkingOwnerImporter},
		{"клиент", &client, &other, 2, ErrMarkingOwnerImporter},
		{"отключённый клиент", &goneClient, &other, 2, ErrMarkingOwnerImporter},
		{"отключённый модератор", &goneModerator, nil, 2, ErrMarkingOwnerImporter},
		{"автор неизвестен", nil, &other, 2, ErrMarkingOwnerImporter},
	} {
		id := f.order(client, true, map[int]int{1: 1, 2: 1}).ID
		if err := f.repo.db.Model(&MarkingFile{}).Where("id = ?", id).UpdateColumns(map[string]any{"created_by": tc.owner, "assignee_id": tc.assignee,
			"client_id": client, "sent_count": tc.sent, "updated_at": past}).Error; err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		want := row(id)
		if tc.want == nil {
			want["created_by"] = float64(heir)
		}
		if err := f.repo.TransferMarkingFile(f.ctx, id, heir); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, ждали %v", tc.name, err, tc.want)
		}
		if got := row(id); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: заказ\n%v, ждали\n%v", tc.name, got, want)
		}
	}
	if err := f.repo.TransferMarkingFile(f.ctx, -1, heir); !errors.Is(err, ErrNotFound) {
		t.Errorf("нет заказа: %v", err)
	}
	// Получателя перепроверяет сама передача: сервис проверил его раньше, роль могли сменить, а его — отключить.
	id := f.order(active, false, map[int]int{1: 1}).ID
	want := row(id)
	for name, to := range map[string]int64{"клиент": client, "отключённый импортёр": gone, "отключённый модератор": goneModerator, "никто": -1} {
		if err := f.repo.TransferMarkingFile(f.ctx, id, to); !errors.Is(err, ErrMarkingImporterGone) {
			t.Errorf("получатель — %s: %v", name, err)
		}
	}
	if got := row(id); !reflect.DeepEqual(got, want) {
		t.Errorf("получатель не импортёр: заказ\n%v, ждали\n%v", got, want)
	}
}

// Переданный заказ — собственный заказ нового импортёра: доступ владельца, в счёте собственных — у него, а не у прежнего
// автора; другие заказы прежнего автора — его. Закрепить такой заказ нельзя, передать самому автору — тоже; дальше (и
// обратно прежнему автору, когда его включат) он передаётся, как любой заказ импортёра.
func TestTransferMarkingFileOwner(t *testing.T) {
	f := newShipmentsFixture(t)
	gone, heir, other := f.user("gone", "Прежний", RoleImporter).ID, f.user("heir", "Новый", RoleImporter).ID, f.user("other", "Другой", RoleImporter).ID
	rows := map[int]int{1: 1}
	id, kept := f.order(gone, false, rows).ID, f.order(gone, false, rows).ID
	disable := func(at any) {
		t.Helper()
		if err := f.repo.db.Model(&User{}).Where("id = ?", gone).Update("disabled_at", at).Error; err != nil {
			t.Fatal(err)
		}
	}
	disable(time.Now())
	own := func(name string, user, want int64) {
		t.Helper()
		if got, err := f.repo.MarkingImporterOwnOrders(f.ctx, user); err != nil || got != want {
			t.Errorf("%s: собственных заказов %d %v, ждали %d", name, got, err, want)
		}
	}
	owner := func(name string, file, want int64) {
		t.Helper()
		if access, err := f.repo.MarkingFileAccess(f.ctx, file); err != nil || access.Owner != want || access.OwnerRole != RoleImporter || access.Assignee != nil {
			t.Errorf("%s: доступ к заказу %d: %+v %v, ждали владельца %d", name, file, access, err, want)
		}
	}
	own("прежний до передачи", gone, 2)
	own("новый до передачи", heir, 0)
	if err := f.repo.TransferMarkingFile(f.ctx, id, heir); err != nil {
		t.Fatal(err)
	}
	own("прежний", gone, 1)
	own("новый", heir, 1)
	owner("передан", id, heir)
	owner("не тронут", kept, gone)
	for name, act := range map[string]error{"закрепить": f.repo.AssignMarkingFile(f.ctx, id, other), "передать ему же": f.repo.TransferMarkingFile(f.ctx, id, heir)} {
		if !errors.Is(act, ErrMarkingOwnerImporter) {
			t.Errorf("%s: %v", name, act)
		}
	}
	// Отключённому вернуть нельзя, включили — можно: возврат — такая же передача, теперь от действующего импортёра.
	if err := f.repo.TransferMarkingFile(f.ctx, id, gone); !errors.Is(err, ErrMarkingImporterGone) {
		t.Errorf("вернуть отключённому: %v", err)
	}
	owner("после отказов", id, heir)
	disable(nil)
	if err := f.repo.TransferMarkingFile(f.ctx, id, gone); err != nil {
		t.Errorf("вернуть прежнему автору: %v", err)
	}
	owner("возвращён", id, gone)
	own("прежний после возврата", gone, 2)
	own("новый после возврата", heir, 0)
}
