package service

import "sort"

// Change — запись справочника, которая появилась (added), пропала (removed) или изменилась (changed)
// при новой загрузке. Key — код или номер записи, Old/New — описание записи до и после.
type Change struct {
	Kind string `json:"kind"`
	Key  string `json:"key"`
	Name string `json:"name,omitempty"`
	Old  string `json:"old,omitempty"`
	New  string `json:"new,omitempty"`
}

// Changes — что изменилось при загрузке: счётчики и первые MaxChanges записей по порядку Key.
type Changes struct {
	Added   int      `json:"added"`
	Removed int      `json:"removed"`
	Changed int      `json:"changed"`
	List    []Change `json:"list"`
}

// MaxChanges ограничивает список: при первой загрузке «новые» — все записи.
const MaxChanges = 500

// Diff сравнивает прежний и новый список по key; запись изменилась, если поменялось её описание describe.
func Diff[T any](before, after []T, key, name, describe func(T) string) Changes {
	old := make(map[string]T, len(before))
	for _, item := range before {
		old[key(item)] = item
	}
	changes := Changes{List: []Change{}}
	for _, item := range after {
		k := key(item)
		previous, ok := old[k]
		delete(old, k)
		switch {
		case !ok:
			changes.Added++
			changes.List = append(changes.List, Change{Kind: "added", Key: k, Name: name(item), New: describe(item)})
		case describe(previous) != describe(item):
			changes.Changed++
			changes.List = append(changes.List, Change{Kind: "changed", Key: k, Name: name(item), Old: describe(previous), New: describe(item)})
		}
	}
	for k, item := range old {
		changes.Removed++
		changes.List = append(changes.List, Change{Kind: "removed", Key: k, Name: name(item), Old: describe(item)})
	}
	sort.Slice(changes.List, func(i, j int) bool { return changes.List[i].Key < changes.List[j].Key })
	if len(changes.List) > MaxChanges {
		changes.List = changes.List[:MaxChanges]
	}
	return changes
}
