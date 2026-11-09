package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
)

// «Справочник» в шапке: общие подсказки сотрудникам по категориям («Керамическая посуда», «Цены» …) — JSON-список
// в app_settings. Читают все вошедшие, правит только администратор (requireAdmin на маршруте).
const (
	hintsSettingKey     = "hints"
	hintsMaxRunes       = 500_000 // весь текст всех категорий, ~200 страниц
	hintsMaxBodyBytes   = 4 << 20 // 500 000 знаков кириллицы в JSON — около 1 МБ, с запасом
	hintsMaxCategories  = 50
	hintsMaxTitleRunes  = 100
	hintsFallbackTitle  = "Общее"
	hintsTitleError     = "У каждой категории должно быть название до 100 знаков"
	hintsCategoryError  = "Категорий больше 50 — объедините часть"
	hintsTooLongMessage = "Справочник длиннее 500 000 знаков — сократите текст"
)

type hintCategory struct {
	Title string `json:"title"`
	Text  string `json:"text"`
}

// parseHints — сохранённое значение в категории. Не JSON (простой текст первой версии справочника) — одна категория «Общее».
func parseHints(value string) []hintCategory {
	categories := []hintCategory{}
	if strings.TrimSpace(value) == "" {
		return categories
	}
	if json.Unmarshal([]byte(value), &categories) != nil {
		return []hintCategory{{Title: hintsFallbackTitle, Text: value}}
	}
	return categories
}

// validateHints — названия обрезаются по краям; пустое или длинное название, слишком много категорий или текста — ошибка.
func validateHints(categories []hintCategory) ([]hintCategory, string) {
	if len(categories) > hintsMaxCategories {
		return nil, hintsCategoryError
	}
	total := 0
	clean := make([]hintCategory, 0, len(categories))
	for _, category := range categories {
		title := strings.TrimSpace(category.Title)
		if title == "" || utf8.RuneCountInString(title) > hintsMaxTitleRunes {
			return nil, hintsTitleError
		}
		total += utf8.RuneCountInString(title) + utf8.RuneCountInString(category.Text)
		clean = append(clean, hintCategory{Title: title, Text: category.Text})
	}
	if total > hintsMaxRunes {
		return nil, hintsTooLongMessage
	}
	return clean, ""
}

func (s *Server) getHints(c *gin.Context) {
	value, err := s.actions.Setting(c.Request.Context(), hintsSettingKey)
	if err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"categories": parseHints(value)})
}

func (s *Server) saveHints(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, hintsMaxBodyBytes)
	var input struct {
		Categories []hintCategory `json:"categories"`
	}
	if c.ShouldBindJSON(&input) != nil {
		badRequest(c, "Не удалось прочитать справочник", "categories")
		return
	}
	categories, problem := validateHints(input.Categories)
	if problem != "" {
		badRequest(c, problem, "categories")
		return
	}
	value, err := json.Marshal(categories)
	if err != nil {
		internalError(c)
		return
	}
	if err := s.actions.SaveSetting(c.Request.Context(), hintsSettingKey, string(value), currentUser(c).ID); err != nil {
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, gin.H{"categories": categories})
}
