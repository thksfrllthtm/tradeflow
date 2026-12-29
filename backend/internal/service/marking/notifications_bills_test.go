package marking

import (
	"context"
	"errors"
	"maps"
	"slices"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Объединение уведомлений: получателя нет или он сам автор (названный или из запроса) — хранилище не спрашивается; ошибка или
// не с чем — false; успех — в хранилище ушло n этому получателю, виды и срок, а запрос оборван — контекст живой.
func TestJoinNotice(t *testing.T) {
	ctx, cancel := context.WithCancel(WithActor(context.Background(), 9))
	cancel()
	n := repository.MarkingNotification{Kind: NoticeCargoBillRejected, Title: "текст", Detail: "вторая", BillID: new(int64(12))}
	for _, tc := range []struct {
		name  string
		id    int64
		log   noticeLog
		joins int
		want  bool
	}{
		{"успех", 2, noticeLog{joinKind: NoticeCargoBillAccepted}, 1, true},
		{"не с чем", 2, noticeLog{}, 1, false},
		{"ошибка", 2, noticeLog{joinKind: NoticeCargoBillAccepted, err: errors.New("БД недоступна")}, 1, false},
		{"получателя нет", 0, noticeLog{joinKind: NoticeCargoBillAccepted}, 0, false},
		{"сам автор", 3, noticeLog{joinKind: NoticeCargoBillAccepted}, 0, false},
		{"автор из запроса", 9, noticeLog{joinKind: NoticeCargoBillAccepted}, 0, false},
	} {
		notices := tc.log
		got := (&Service{Notifications: &notices}).joinNotice(ctx, 3, toSender, NoticeCargoBillAccepted, cargoDecisions, n, tc.id)
		if got != tc.want || notices.joins != tc.joins || notices.writes != 0 || notices.ctxErr != nil {
			t.Errorf("%s: %v, обращений %d (записей %d, контекст %v), ждали %v и %d", tc.name, got, notices.joins, notices.writes, notices.ctxErr, tc.want, tc.joins)
		}
		if tc.joins > 0 && (notices.within != 2*time.Minute || !slices.Equal(notices.among, []string{"cargo_bill_accepted", "cargo_bill_rejected", "cargo_bill_undone"}) ||
			!slices.Equal(notices.roles, []string{repository.RoleClient, repository.RoleSupplier})) {
			t.Errorf("%s: виды %q, срок %v, роли %q", tc.name, notices.among, notices.within, notices.roles)
		}
		if !tc.want {
			continue
		}
		if len(notices.joined) != 1 {
			t.Fatalf("%s: %+v", tc.name, notices.joined)
		}
		if item := notices.joined[0]; item.UserID != 2 || item.Kind != "cargo_bill_rejected" || item.Title != "текст" || item.Detail != "вторая" || item.BillID == nil || *item.BillID != 12 {
			t.Errorf("%s: %+v", tc.name, item)
		}
	}
	if (&Service{}).joinNotice(ctx, 3, toSender, NoticeCargoBillAccepted, cargoDecisions, n, 2) {
		t.Error("выключены: объединено")
	}
}

// Отправитель накладной запоминается, только если это известный сотрудник, а не сам клиент; запись не удалась или уведомления
// выключены — без паники; запрос оборван — запись с живым контекстом.
func TestMarkSender(t *testing.T) {
	const bill, client = 12, 2
	for _, tc := range []struct {
		name   string
		actor  int64
		err    error
		writes int
		want   map[int64]int64
	}{
		{"сотрудник", 5, nil, 1, map[int64]int64{bill: 5}},
		{"сам клиент", client, nil, 0, nil},
		{"неизвестен", 0, nil, 0, nil},
		{"запись не удалась", 5, errors.New("БД недоступна"), 1, nil},
	} {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if tc.actor != 0 {
			ctx = WithActor(ctx, tc.actor)
		}
		notices := &noticeLog{err: tc.err}
		(&Service{Notifications: notices}).markSender(ctx, bill, client)
		if !maps.Equal(notices.senders, tc.want) || notices.writes != tc.writes || notices.ctxErr != nil {
			t.Errorf("%s: %v (обращений %d, контекст %v), ждали %v", tc.name, notices.senders, notices.writes, notices.ctxErr, tc.want)
		}
	}
	(&Service{}).markSender(WithActor(context.Background(), 5), bill, client)
}

// Последняя решённая строка: первая из строк с самым поздним временем решения; нерешённые — раньше любых решённых. Строка без
// своего решения в решённой накладной получает время накладной (shipmentItems). Состав пуст или не прочитан — nil.
func TestLastDecided(t *testing.T) {
	const early, late = `"2026-12-28T10:00:00Z"`, `"2026-12-28T12:00:00Z"`
	row := func(file, decided string) string {
		return `{"fileId":` + file + `,"sourceRow":5,"status":"rejected","decidedAt":` + decided + `}`
	}
	waiting := `{"fileId":9,"sourceRow":5,"status":"sent","decidedAt":null}`
	decidedAt := time.Date(2026, 12, 28, 13, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name, items string
		status      string
		decidedAt   *time.Time
		want        int64 // заказ строки; 0 — nil
	}{
		{"последняя в конце", `[` + row("1", early) + `,` + row("2", late) + `]`, "sent", nil, 2},
		{"последняя в начале", `[` + row("1", late) + `,` + row("2", early) + `]`, "sent", nil, 1},
		{"одним временем — первая", `[` + row("1", early) + `,` + row("2", late) + `,` + row("3", late) + `]`, "sent", nil, 2},
		{"ждущая не в счёт", `[` + waiting + `,` + row("1", early) + `,` + waiting + `]`, "sent", nil, 1},
		{"решённая без времени не в счёт", `[` + row("1", "null") + `,` + row("2", early) + `]`, "sent", nil, 2},
		{"накладную решили целиком", `[` + row("1", late) + `,` + waiting + `]`, "rejected", &decidedAt, 9},
		{"пустой состав", `[]`, "sent", nil, 0},
		{"null", `null`, "sent", nil, 0},
		{"состава нет", ``, "sent", nil, 0},
		{"битый JSON", `{`, "sent", nil, 0},
	} {
		var got int64
		if last := lastDecided(repository.MarkingShipment{Status: tc.status, DecidedAt: tc.decidedAt, Items: repository.JSON(tc.items)}); last != nil {
			got = last.FileID
		}
		if got != tc.want {
			t.Errorf("%s: заказ %d, ждали %d", tc.name, got, tc.want)
		}
	}
}
