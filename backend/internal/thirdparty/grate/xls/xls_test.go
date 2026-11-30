package xls

import (
	"bytes"
	"encoding/binary"
	"testing"
)

// Рисунки (MsoDrawingGroup и его Continue, MsoDrawing) не копируются, позиция листа в BoundSheet8 указывает на BOF
// листа в сжатом потоке; Continue после обычной записи остаётся.
func TestReadWithoutDrawings(t *testing.T) {
	record := func(typ recordType, data []byte) []byte {
		out := binary.LittleEndian.AppendUint16(nil, uint16(typ))
		out = binary.LittleEndian.AppendUint16(out, uint16(len(data)))
		return append(out, data...)
	}
	bof := []byte{0x00, 0x06, 0x05, 0x00, 0, 0, 0xCC, 0x07, 0, 0, 0, 0, 0, 0, 0, 0}
	picture := bytes.Repeat([]byte{0xAB}, 1000)
	globals := record(RecTypeBOF, bof)
	sheetAt := len(globals)
	globals = append(globals, record(RecTypeBoundSheet8, []byte{0, 0, 0, 0, 0, 0, 1, 0, 'A'})...)
	globals = append(globals, record(RecTypeMsoDrawingGroup, picture)...)
	globals = append(globals, record(RecTypeContinue, picture)...)
	globals = append(globals, record(RecTypeCodePage, []byte{0xB0, 0x04})...)
	globals = append(globals, record(RecTypeContinue, []byte{2})...)
	globals = append(globals, record(RecTypeEOF, nil)...)
	sheet := record(RecTypeBOF, bof)
	sheet = append(sheet, record(RecTypeMsoDrawing, picture)...)
	sheet = append(sheet, record(RecTypeEOF, nil)...)
	binary.LittleEndian.PutUint32(globals[sheetAt+4:], uint32(len(globals)))
	stream := append(globals, sheet...)

	raw, encrypted, err := readWithoutDrawings(bytes.NewReader(stream))
	if err != nil || encrypted {
		t.Fatal(err, encrypted)
	}
	if bytes.Contains(raw, picture[:100]) {
		t.Error("рисунок остался в потоке")
	}
	want := len(globals) - 2*(4+len(picture))
	if got := binary.LittleEndian.Uint32(raw[sheetAt+4:]); int(got) != want || recordType(binary.LittleEndian.Uint16(raw[got:])) != RecTypeBOF {
		t.Errorf("позиция листа %d, а BOF листа на %d", got, want)
	}
	if len(raw) != want+len(sheet)-(4+len(picture)) {
		t.Errorf("длина потока %d", len(raw))
	}

	b := &WorkBook{}
	if err := b.loadFromStream(raw); err != nil {
		t.Fatal(err)
	}
	if len(b.sheets) != 1 || b.pos2substream[int64(b.sheets[0].Position)] != 1 {
		t.Errorf("лист %+v, подпотоки %v", b.sheets, b.pos2substream)
	}

	filePass := append(record(RecTypeBOF, bof), record(RecTypeFilePass, []byte{1, 0})...)
	if _, encrypted, _ := readWithoutDrawings(bytes.NewReader(filePass)); !encrypted {
		t.Error("FilePass не замечен")
	}
}
