package marking

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
)

// Что ждёт сотрудника — заказы и накладные из хранилища; не прочиталось хоть что-то или уведомления выключены — пусто целиком.
func TestStaffWork(t *testing.T) {
	broken := errors.New("БД недоступна")
	bills := repository.MarkingWaitingBills{Cargo: []int64{4}, Importer: []int64{5, 6}, Client: []int64{7}}
	for _, tc := range []struct {
		name    string
		notices *noticeLog
		want    StaffWork
	}{
		{"прочитано", &noticeLog{orders: 2, bills: bills}, StaffWork{Orders: []int64{1, 2}, Bills: bills}},
		{"заказы не прочитаны", &noticeLog{orders: 2, bills: bills, err: broken}, StaffWork{}},
		{"накладные не прочитаны", &noticeLog{orders: 2, bills: bills, billsErr: broken}, StaffWork{}},
	} {
		if got := (&Service{Notifications: tc.notices}).StaffWork(context.Background(), 2); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %+v, ждали %+v", tc.name, got, tc.want)
		}
	}
	if got := (&Service{}).StaffWork(context.Background(), 2); !reflect.DeepEqual(got, StaffWork{}) {
		t.Errorf("выключены: %+v", got)
	}
}
