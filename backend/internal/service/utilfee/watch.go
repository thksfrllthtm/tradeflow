package utilfee

// Слежение за приказами утильсбора: справочники в data.go заполнены по определённым редакциям; страница
// «Обновление данных» сверяет с ними сводную редакцию на adilet и пишет, что вышла новая — ставки правятся
// вручную с тестом (расчёт денег автоматически не меняется).

import (
	"context"
	"sync"
	"time"
)

// WatchedAct — приказ и редакция, по которой заполнены справочники (ГГГГ-ММ-ДД).
type WatchedAct struct {
	Code, Name, Revision string
}

// Watched — обновить Revision вместе со справочниками data.go при переходе на новую редакцию.
var Watched = []WatchedAct{
	{Code: "V2100025100", Name: "Методика № 448", Revision: "2026-05-07"},
	{Code: "V2200030484", Name: "перечень № 689", Revision: "2023-10-13"},
}

// WatchStatus — приказ: редакция в программе (Revision) и на adilet (Current, "" — не узнали); Newer — на adilet
// новее; Failed — сайт не ответил или не указал дату.
type WatchStatus struct {
	Code     string `json:"code"`
	Name     string `json:"name"`
	URL      string `json:"url"`
	Revision string `json:"revision"`
	Current  string `json:"current,omitempty"`
	Newer    bool   `json:"newer,omitempty"`
	Failed   bool   `json:"failed,omitempty"`
}

// Watch — редакции приказов; fetch — дата сводной редакции на adilet (нулевая — не указана).
func Watch(ctx context.Context, fetch func(context.Context, string) (time.Time, error)) []WatchStatus {
	result := make([]WatchStatus, 0, len(Watched))
	for _, act := range Watched {
		status := WatchStatus{Code: act.Code, Name: act.Name, URL: "https://adilet.zan.kz/rus/docs/" + act.Code, Revision: act.Revision}
		current, err := fetch(ctx, act.Code)
		if err != nil || current.IsZero() {
			status.Failed = true
		} else {
			status.Current = current.Format("2006-01-02")
			status.Newer = status.Current > act.Revision
		}
		result = append(result, status)
	}
	return result
}

// watchCache — последний ответ без сбоев.
// ponytail: в памяти одного экземпляра backend, после перезапуска adilet спрашивается заново.
var watchCache struct {
	mu     sync.Mutex
	at     time.Time
	result []WatchStatus
}

// WatchCached — Watch и когда сверено; удачный ответ хранится 6 часов, fresh — спросить adilet заново
// (кнопка «Проверить сейчас»).
func WatchCached(ctx context.Context, fetch func(context.Context, string) (time.Time, error), fresh bool) ([]WatchStatus, time.Time) {
	watchCache.mu.Lock()
	defer watchCache.mu.Unlock()
	if !fresh && watchCache.result != nil && time.Since(watchCache.at) < 6*time.Hour {
		return watchCache.result, watchCache.at
	}
	result, now := Watch(ctx, fetch), time.Now()
	for _, status := range result {
		if status.Failed {
			return result, now
		}
	}
	watchCache.result, watchCache.at = result, now
	return result, now
}
