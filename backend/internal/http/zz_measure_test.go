package httpapi

import (
	"bytes"
	"context"
	"os"
	"runtime"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/marking"
	"github.com/xuri/excelize/v2"
)

const measureFile = `C:\Users\eerrs\Desktop\East Trans Logistic\Маркировка\ОБУВЬ\НАТАЛЬЯ L714\L714_592пар\L714---список на обувь(2)(1).xlsx`

var sampleNow func()

func heapPeak(run func()) (peakInuse, peakSys uint64) {
	var stop atomic.Bool
	var mu sync.Mutex
	sampleNow = func() {
		// sampler
		runtime.ReadMemStats(&m)
		mu.Lock()
		peakInuse, peakSys = max(peakInuse, m.HeapInuse), max(peakSys, m.Sys)
		mu.Unlock()
	}
	done := make(chan struct{})
	go func() {
		// sampler
		for !stop.Load() {
			sampleNow()
			time.Sleep(5 * time.Millisecond)
		}
		close(done)
	}()
	run()
	stop.Store(true)
	<-done
	return
}

func baseline() uint64 {
	runtime.GC()
	debug.FreeOSMemory()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapInuse
}

func TestZZMeasure(t *testing.T) {
	debug.SetMemoryLimit(400 << 20)
	book, err := excelize.OpenFile(measureFile)
	if err != nil {
		t.Fatal(err)
	}
	sheet := book.GetSheetList()[0]
	book.Close()
	data, err := os.ReadFile(measureFile)
	if err != nil {
		t.Fatal(err)
	}
	server, repo := markingServer(repository.RoleAdmin)
	slot := &visionSlot{checkSlot: checkSlot{markingSlot: markingSlot{name: "checker"},
		reply: `{"items":[{"id":1,"field":"color","text":"цвет?","suggestion":"Синий"}]}`}, photoReply: `{"value":"Синий","sure":true}`}
	useSlots(server, repo, slot, &markingSlot{name: "second"})
	key, _ := repo.store.PutMarkingSource(context.Background(), 1, "заказ.xlsx", bytes.NewReader(data), int64(len(data)))
	id := addFile(t, repo, "заказ.xlsx", `[]`, key)

	mb := func(v uint64) float64 { return float64(v) / (1 << 20) }
	base := baseline()
	inuse, sys := heapPeak(func() {
		view, err := server.marking.ChangeSheet(context.Background(), id, sheet)
		if err != nil {
			t.Fatal(err)
		}
		sampleNow()
		t.Logf("лист %q, строк %d", sheet, len(view.Rows))
	})
	t.Logf("ChangeSheet: база %.0f МБ (в т.ч. файл в памяти store %.0f МБ), пик HeapInuse +%.0f МБ, Sys %.0f МБ", mb(base), mb(uint64(len(data))), mb(inuse-base), mb(sys))

	base = baseline()
	inuse, sys = heapPeak(func() {
		if _, err := server.marking.CheckFile(context.Background(), id); err != nil {
			t.Fatal(err)
		}
	})
	t.Logf("CheckFile: пик HeapInuse +%.0f МБ, Sys %.0f МБ, запросов по фото %d", mb(inuse-base), mb(sys), slot.photos)

	base = baseline()
	inuse, sys = heapPeak(func() {
		source, size, release, err := repo.store.MarkingSourceFile(context.Background(), key)
		if err != nil {
			t.Fatal(err)
		}
		defer release()
		photos := marking.Photos(source, size, "заказ.xlsx", sheet)
		total := 0
		for _, p := range photos {
			total += len(p)
		}
		sampleNow()
		t.Logf("фото листа: %d, байт %.0f МБ", len(photos), mb(uint64(total)))
	})
	t.Logf("новый путь (временный файл + Photos): пик HeapInuse +%.0f МБ, Sys %.0f МБ", mb(inuse-base), mb(sys))

	base = baseline()
	inuse, sys = heapPeak(func() {
		copyData := bytes.Clone(data) // как раньше: исходник целиком в []byte
		photos := marking.Photos(bytes.NewReader(copyData), int64(len(copyData)), "заказ.xlsx", sheet)
		t.Logf("фото листа: %d", len(photos))
		sampleNow()
		runtime.KeepAlive(copyData)
	})
	t.Logf("старый путь (bytes + Photos): пик HeapInuse +%.0f МБ, Sys %.0f МБ", mb(inuse-base), mb(sys))
}
