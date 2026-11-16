package trademarks

// Файл реестра на сайте КГД: страница документа на gov.kz постоянная, при обновлении КГД меняет файл, путь
// которого содержит дату выкладки (/uploads/2026/11/9/…xls). Страница «Обновление данных» сравнивает её с
// датой последней загрузки и сообщает администратору, что вышел новый реестр.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sync"
	"time"
)

const (
	SourcePage     = "https://www.gov.kz/org/kgd/documents/details/287869?lang=ru"
	sourceHost     = "https://www.gov.kz"
	sourceTimeout  = 20 * time.Second
	sourceCacheFor = 6 * time.Hour
	sourceMaxBytes = 5 << 20
)

// SourceFile — файл реестра на сайте КГД: ссылка и дата выкладки (ГГГГ-ММ-ДД).
type SourceFile struct {
	URL  string `json:"url"`
	Date string `json:"date"`
}

var sourceFilePattern = regexp.MustCompile(`/uploads/(\d{4})/(\d{1,2})/(\d{1,2})/[\w.-]+\.xlsx?\b`)

// parseSourceFile — самый новый файл .xls/.xlsx на странице документа.
func parseSourceFile(page string) (SourceFile, bool) {
	best := SourceFile{}
	for _, match := range sourceFilePattern.FindAllStringSubmatch(page, -1) {
		date := fmt.Sprintf("%s-%02s-%02s", match[1], match[2], match[3])
		if date > best.Date {
			best = SourceFile{URL: sourceHost + match[0], Date: date}
		}
	}
	return best, best.URL != ""
}

// sourceCache — последний ответ сайта КГД.
// ponytail: в памяти одного экземпляра backend, после перезапуска сайт спрашивается заново.
type sourceCache struct {
	mu   sync.Mutex
	file SourceFile
	at   time.Time
}

var errSourceNotFound = errors.New("на странице КГД нет файла реестра")

// LatestSource — файл реестра на сайте КГД (ответ хранится 6 часов).
func (s *Service) LatestSource(ctx context.Context) (SourceFile, error) {
	s.source.mu.Lock()
	defer s.source.mu.Unlock()
	if s.source.file.URL != "" && time.Since(s.source.at) < sourceCacheFor {
		return s.source.file, nil
	}
	ctx, cancel := context.WithTimeout(ctx, sourceTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, SourcePage, nil)
	if err != nil {
		return SourceFile{}, err
	}
	request.Header.Set("User-Agent", "Mozilla/5.0 (compatible; TradeFlow/1.0; +internal customs estimate tool)")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return SourceFile{}, fmt.Errorf("сайт КГД: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return SourceFile{}, fmt.Errorf("сайт КГД: ответ %d", response.StatusCode)
	}
	page, err := io.ReadAll(io.LimitReader(response.Body, sourceMaxBytes))
	if err != nil {
		return SourceFile{}, fmt.Errorf("сайт КГД: %w", err)
	}
	file, ok := parseSourceFile(string(page))
	if !ok {
		return SourceFile{}, errSourceNotFound
	}
	s.source.file, s.source.at = file, time.Now()
	return file, nil
}
