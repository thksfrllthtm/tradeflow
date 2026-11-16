package nct

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"testing"
)

// Справочник из API: страницы не больше 100 (иначе 422, как у НКТ), все 250 элементов без потерь и повторов —
// считает ли НКТ страницы с 0, строго с 1 (страница 0 — 422) или с 1, отдавая на странице 0 первую.
func TestDictionaryItemsPaging(t *testing.T) {
	const total = 250
	for name, firstPage := range map[string]int{"с нуля": 0, "строго с единицы": 1, "с единицы, 0 = 1": -1} {
		t.Run(name, func(t *testing.T) {
			calls := 0
			client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
				calls++
				page, _ := strconv.Atoi(r.URL.Query().Get("page"))
				size, _ := strconv.Atoi(r.URL.Query().Get("size"))
				if size < 1 || size > 100 || firstPage == 1 && page < 1 {
					w.WriteHeader(http.StatusUnprocessableEntity)
					w.Write([]byte(`{"message":"Field 'size' must be between 1 and 100"}`))
					return
				}
				index := page // номер страницы с нуля
				if firstPage != 0 {
					index = max(page-1, 0)
				}
				body := DictionaryPage{Content: []DictionaryItem{}, TotalElements: total}
				for i := index * size; i < min((index+1)*size, total); i++ {
					item := DictionaryItem{Code: fmt.Sprintf("C%03d", i)}
					item.Properties.NameRu = "Страна " + item.Code
					body.Content = append(body.Content, item)
				}
				json.NewEncoder(w).Encode(body)
			})
			items, err := dictionaryItems(context.Background(), client, "country")
			if err != nil {
				t.Fatal(err)
			}
			seen := map[string]bool{}
			for _, item := range items {
				seen[item.Code] = true
			}
			if len(items) != total || len(seen) != total || items[0].NameRu != "Страна C000" || calls > 6 {
				t.Fatalf("элементов %d (разных %d), запросов %d", len(items), len(seen), calls)
			}
		})
	}
}
