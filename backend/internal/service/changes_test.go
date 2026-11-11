package service

import (
	"reflect"
	"testing"
)

func TestDiff(t *testing.T) {
	type row struct{ code, name, rate string }
	key := func(r row) string { return r.code }
	name := func(r row) string { return r.name }
	describe := func(r row) string { return r.rate }
	before := []row{{"1", "a", "5"}, {"2", "b", "8"}, {"3", "c", "0"}}
	after := []row{{"3", "c2", "0"}, {"2", "b", "6"}, {"4", "d", "1"}}

	got := Diff(before, after, key, name, describe)
	want := Changes{Added: 1, Removed: 1, Changed: 1, List: []Change{
		{Kind: "removed", Key: "1", Name: "a", Old: "5"},
		{Kind: "changed", Key: "2", Name: "b", Old: "8", New: "6"},
		{Kind: "added", Key: "4", Name: "d", New: "1"},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Diff:\n got %+v\nwant %+v", got, want)
	}
}
