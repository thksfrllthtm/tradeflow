package httpapi

import (
	"testing"
	"time"
)

// Расписание вызывает проверку каждый день: она идёт, только если с начала недели (понедельник 03:00 UTC)
// проверки не было — так пропущенный GitHub понедельничный запуск догоняется на следующий день.
func TestCheckedThisWeek(t *testing.T) {
	at := func(value string) time.Time { parsed, _ := time.Parse(time.RFC3339, value); return parsed }
	cases := []struct {
		name, last, now string
		want            bool
	}{
		{"вторник, прошлая — прошлый вторник", "2026-11-10T12:20:00Z", "2026-11-17T03:17:00Z", false},
		{"вторник, прошлая — в понедельник", "2026-11-16T07:11:00Z", "2026-11-17T03:17:00Z", true},
		{"понедельник до 03:00 — неделя ещё прошлая", "2026-11-10T12:20:00Z", "2026-11-16T02:00:00Z", true},
		{"понедельник после 03:00", "2026-11-10T12:20:00Z", "2026-11-16T03:17:00Z", false},
		{"воскресенье, прошлая — в понедельник", "2026-11-16T07:11:00Z", "2026-11-22T03:17:00Z", true},
	}
	for _, item := range cases {
		if got := checkedThisWeek(at(item.last), at(item.now)); got != item.want {
			t.Errorf("%s: %v", item.name, got)
		}
	}
}
