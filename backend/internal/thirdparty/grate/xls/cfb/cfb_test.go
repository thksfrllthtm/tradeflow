package cfb

import (
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"testing"
)

// testFile — синтетический документ версии 3 (сектор 512 байт): FAT в секторе 0, каталог в 1, mini FAT в 2–3
// (два сектора), mini stream в 4–20 (132 мини-сектора), поток «Data» на 100 байт в мини-секторах 130–131 — во втором
// секторе mini FAT.
type testFile struct {
	h       header
	sectors [][]byte
}

const (
	testSectors  = 21
	testMiniSize = 132 * 64
	testDataSize = 100
)

func newTestFile() *testFile {
	f := &testFile{sectors: make([][]byte, testSectors)}
	for i := range f.sectors {
		f.sectors[i] = make([]byte, 512)
	}
	h := &f.h
	h.Signature = 0xe11ab1a1e011cfd0
	h.MinorVersion, h.MajorVersion, h.ByteOrder = 0x3E, 3, 0xFFFE
	h.SectorShift, h.MiniSectorShift = 9, 6
	h.NumFATSectors = 1
	h.FirstDirectorySectorLocation = 1
	h.MiniStreamCutoffSize = 4096
	h.FirstMiniFATSectorLocation, h.NumMiniFATSectors = 2, 2
	h.FirstDIFATSectorLocation = secEndOfChain
	for i := range h.DIFAT {
		h.DIFAT[i] = secFree
	}
	h.DIFAT[0] = 0

	for i := range 128 {
		f.setFAT(uint32(i), secFree)
	}
	f.setFAT(0, secFAT)
	f.setFAT(1, secEndOfChain)
	f.setFAT(2, 3)
	f.setFAT(3, secEndOfChain)
	for s := uint32(4); s < 20; s++ {
		f.setFAT(s, s+1)
	}
	f.setFAT(20, secEndOfChain)

	f.setDir(0, "Root Entry", typeRootStorage, 4, testMiniSize)
	f.setDir(1, "Data", typeStream, 130, testDataSize)

	for i := range 256 {
		f.setMiniFAT(uint32(i), secFree)
	}
	f.setMiniFAT(130, 131)
	f.setMiniFAT(131, secEndOfChain)
	copy(f.miniSector(130), testData()[:64])
	copy(f.miniSector(131), testData()[64:])
	return f
}

func testData() []byte {
	data := make([]byte, testDataSize)
	for i := range data {
		data[i] = byte(i + 1)
	}
	return data
}

func (f *testFile) setFAT(sid, next uint32) {
	binary.LittleEndian.PutUint32(f.sectors[0][4*sid:], next)
}

func (f *testFile) setMiniFAT(sid, next uint32) {
	binary.LittleEndian.PutUint32(f.sectors[2+sid/128][4*(sid%128):], next)
}

func (f *testFile) miniSector(sid uint32) []byte {
	offs := sid * 64
	return f.sectors[4+offs/512][offs%512:][:64]
}

func (f *testFile) setDir(i int, name string, typ objectType, start int32, size uint64) {
	d := directory{ObjectType: typ, StartingSectorLocation: start, StreamSize: size,
		LeftSiblingID: secFree, RightSiblingID: secFree, ChildID: secFree}
	for j, r := range name {
		d.Name[j] = uint16(r)
	}
	d.NameByteLen = int16(2 * (len(name) + 1))
	var buf bytes.Buffer
	binary.Write(&buf, binary.LittleEndian, &d)
	copy(f.sectors[1][128*i:], buf.Bytes())
}

func (f *testFile) write(t *testing.T) string {
	t.Helper()
	var buf bytes.Buffer
	binary.Write(&buf, binary.LittleEndian, &f.h)
	buf.Write(make([]byte, 512-buf.Len()))
	for _, s := range f.sectors {
		buf.Write(s)
	}
	name := filepath.Join(t.TempDir(), "test.xls")
	if err := os.WriteFile(name, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return name
}

func (f *testFile) readData(t *testing.T) ([]byte, error) {
	t.Helper()
	doc, err := Open(f.write(t))
	if err != nil {
		return nil, err
	}
	defer doc.Close()
	r, err := doc.Open("Data")
	if err != nil {
		return nil, err
	}
	return io.ReadAll(r)
}

// Поток в мини-секторах после 128-го: его записи — во втором секторе mini FAT.
func TestMiniStreamSecondMiniFATSector(t *testing.T) {
	got, err := newTestFile().readData(t)
	if err != nil || !bytes.Equal(got, testData()) {
		t.Fatalf("%v %v", got, err)
	}
}

// Отрицательные и огромные счётчики секторов в заголовке — ошибка формата, а не паника или гигантский make.
func TestCorruptHeaderCounts(t *testing.T) {
	for name, mutate := range map[string]func(h *header){
		"FAT -1":          func(h *header) { h.NumFATSectors = -1 },
		"FAT max":         func(h *header) { h.NumFATSectors = 0x7FFFFFFF },
		"mini FAT -5":     func(h *header) { h.NumMiniFATSectors = -5 },
		"mini FAT max":    func(h *header) { h.NumMiniFATSectors = 0x7FFFFFFF },
		"DIFAT -1":        func(h *header) { h.NumDIFATSectors = -1 },
		"DIFAT max":       func(h *header) { h.NumDIFATSectors = 0x7FFFFFFF },
		"mini FAT > file": func(h *header) { h.NumMiniFATSectors = testSectors + 2 },
	} {
		t.Run(name, func(t *testing.T) {
			f := newTestFile()
			mutate(&f.h)
			if doc, err := Open(f.write(t)); err == nil {
				doc.Close()
				t.Fatal("ждали ошибку формата")
			}
		})
	}
}

// Замкнутая цепочка DIFAT: читается не больше NumDIFATSectors секторов, Open не зацикливается.
func TestDIFATLoop(t *testing.T) {
	f := newTestFile()
	difat := make([]byte, 512)
	for i := range 128 {
		binary.LittleEndian.PutUint32(difat[4*i:], secFree)
	}
	binary.LittleEndian.PutUint32(difat, 0)        // FAT-сектор 0 ещё раз
	binary.LittleEndian.PutUint32(difat[508:], 21) // следующий сектор DIFAT — он сам
	f.sectors = append(f.sectors, difat)
	f.setFAT(21, secDIFAT)
	f.h.NumDIFATSectors, f.h.FirstDIFATSectorLocation = 1, 21

	doc, err := Open(f.write(t))
	if err != nil {
		t.Fatal(err)
	}
	defer doc.Close()
	if len(doc.fat) != 2*128 {
		t.Errorf("записей FAT %d", len(doc.fat))
	}
}

// Заявленный размер обычного потока больше файла (и цепочка FAT замкнута) — ошибка без цикла по цепочке.
func TestStreamSizeBeyondFile(t *testing.T) {
	f := newTestFile()
	f.setFAT(4, 4)
	f.setDir(1, "Data", typeStream, 4, 0xFFFFFFFF)
	if _, err := f.readData(t); err == nil {
		t.Fatal("ждали ошибку")
	}
}

// Испорченный mini stream: ошибка или чтение в пределах размера, но не паника и не зацикливание.
func TestCorruptMiniStream(t *testing.T) {
	for name, tc := range map[string]struct {
		mutate  func(f *testFile)
		wantErr bool
	}{
		"mini stream больше файла": {func(f *testFile) { f.setDir(0, "Root Entry", typeRootStorage, 4, 0xFFFFFFFF) }, true},
		"mini FAT за пределами":    {func(f *testFile) { f.setMiniFAT(130, 5000) }, true},
		"мини-сектор за пределами": {func(f *testFile) { f.setDir(1, "Data", typeStream, 200, testDataSize) }, true},
		"сектор FAT за пределами":  {func(f *testFile) { f.setFAT(10, 5000) }, true},
		"замкнутая mini FAT":       {func(f *testFile) { f.setMiniFAT(130, 130) }, false},
		"замкнутый mini stream":    {func(f *testFile) { f.setFAT(20, 4) }, false},
	} {
		t.Run(name, func(t *testing.T) {
			f := newTestFile()
			tc.mutate(f)
			got, err := f.readData(t)
			if (err != nil) != tc.wantErr {
				t.Fatalf("ошибка %v, ждали ошибку: %v", err, tc.wantErr)
			}
			if err == nil && len(got) != testDataSize {
				t.Errorf("прочитано %d байт", len(got))
			}
		})
	}
}

// Файл, который не открылся, закрыт: на Windows открытый файл не удалить.
func TestOpenClosesFileOnError(t *testing.T) {
	f := newTestFile()
	f.h.NumFATSectors = -1
	name := f.write(t)
	if _, err := Open(name); err == nil {
		t.Fatal("ждали ошибку")
	}
	if err := os.Remove(name); err != nil {
		t.Fatal(err)
	}
}
