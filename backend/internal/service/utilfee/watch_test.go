package utilfee

import (
	"context"
	"errors"
	"testing"
	"time"
)

// Редакции приказов на adilet против тех, по которым заполнены справочники: та же, новее, сайт не ответил или
// не указал дату.
func TestWatch(t *testing.T) {
	day := func(value string) time.Time { parsed, _ := time.Parse("2006-01-02", value); return parsed }
	revisions := map[string]time.Time{"V2100025100": day("2026-12-01")}
	got := Watch(context.Background(), func(_ context.Context, code string) (time.Time, error) {
		if code == "V2200030484" {
			return time.Time{}, errors.New("timeout")
		}
		return revisions[code], nil
	})
	want := []WatchStatus{
		{Code: "V2100025100", Name: "Методика № 448", URL: "https://adilet.zan.kz/rus/docs/V2100025100", Revision: "2026-05-07", Current: "2026-12-01", Newer: true},
		{Code: "V2200030484", Name: "перечень № 689", URL: "https://adilet.zan.kz/rus/docs/V2200030484", Revision: "2023-10-13", Failed: true},
	}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("%+v", got)
	}
	same := Watch(context.Background(), func(_ context.Context, code string) (time.Time, error) {
		return map[string]time.Time{"V2100025100": day("2026-05-07"), "V2200030484": time.Time{}}[code], nil
	})
	if same[0].Newer || same[0].Failed || same[0].Current != "2026-05-07" || !same[1].Failed {
		t.Fatalf("%+v", same)
	}
}

// Ответ без сбоев запоминается; fresh — adilet спрашивается заново.
func TestWatchCachedFresh(t *testing.T) {
	calls := 0
	fetch := func(_ context.Context, code string) (time.Time, error) {
		calls++
		return time.Date(2026, 5, 7, 0, 0, 0, 0, time.UTC), nil
	}
	_, first := WatchCached(context.Background(), fetch, true)
	_, cached := WatchCached(context.Background(), fetch, false)
	if calls != len(Watched) || !cached.Equal(first) {
		t.Fatalf("calls %d, %v %v", calls, first, cached)
	}
	WatchCached(context.Background(), fetch, true)
	if calls != 2*len(Watched) {
		t.Fatalf("fresh: calls %d", calls)
	}
}
