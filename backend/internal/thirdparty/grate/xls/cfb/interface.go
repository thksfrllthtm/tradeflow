package cfb

import (
	"fmt"
	"io"
	"os"
)

// Open a Compound File Binary Format document. The file stays open until Close:
// streams are read from it.
func Open(filename string) (*Document, error) {
	d := &Document{}
	f, err := os.Open(filename)
	if err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok { // also on a panic in load
			f.Close()
		}
	}()
	info, err := f.Stat()
	if err == nil {
		err = d.load(f, info.Size())
	}
	if err != nil {
		return nil, err
	}
	ok = true
	return d, nil
}

// Close closes the file; streams of the document can't be read after it.
func (d *Document) Close() error {
	return d.file.Close()
}

// List the streams contained in the document.
func (d *Document) List() ([]string, error) {
	var res []string
	for _, e := range d.dir {
		if e.ObjectType == typeStream {
			res = append(res, e.String())
		}
	}
	return res, nil
}

// Open the named stream contained in the document.
func (d *Document) Open(name string) (io.Reader, error) {
	for _, e := range d.dir {
		if e.String() == name && e.ObjectType == typeStream {
			if e.StreamSize < uint64(d.header.MiniStreamCutoffSize) {
				return d.getMiniStreamReader(uint32(e.StartingSectorLocation), e.StreamSize)
			} else if e.StreamSize != 0 {
				return d.getStreamReader(uint32(e.StartingSectorLocation), e.StreamSize)
			}
		}
	}
	return nil, fmt.Errorf("cfb: stream '%s' not found", name)
}
