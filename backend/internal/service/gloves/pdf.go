package gloves

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// ErrNoConverter — на сервере нет LibreOffice, PDF сделать нечем.
var ErrNoConverter = errors.New("на сервере нет LibreOffice: PDF спецификации не сделать")

const convertTimeout = 90 * time.Second

// convertSlot — LibreOffice занимает сотни мегабайт, поэтому преобразование всегда одно. Канал, а
// не мьютекс: ждущий запрос можно отменить.
var convertSlot = make(chan struct{}, 1)

// ConvertToPDF превращает документ Word в PDF программой LibreOffice.
func ConvertToPDF(ctx context.Context, docx []byte) ([]byte, error) {
	program, err := exec.LookPath("soffice")
	if err != nil {
		if program, err = exec.LookPath("libreoffice"); err != nil {
			return nil, ErrNoConverter
		}
	}
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, convertTimeout)
		defer cancel()
	}
	select {
	case convertSlot <- struct{}{}:
		defer func() { <-convertSlot }()
	case <-ctx.Done():
		return nil, fmt.Errorf("очередь на PDF: %w", ctx.Err())
	}

	dir, err := os.MkdirTemp("", "gloves-pdf-")
	if err != nil {
		return nil, fmt.Errorf("временный каталог для PDF: %w", err)
	}
	defer os.RemoveAll(dir)
	source := filepath.Join(dir, "in.docx")
	if err := os.WriteFile(source, docx, 0o600); err != nil {
		return nil, fmt.Errorf("записать документ для PDF: %w", err)
	}
	command := exec.CommandContext(ctx, program, "--headless", "--norestore",
		"-env:UserInstallation="+fileURL(filepath.Join(dir, "profile")),
		"--convert-to", "pdf", "--outdir", dir, source)
	// soffice запускает дочерний процесс: при отмене завершается вся группа, а закрытия вывода долго не ждём.
	killGroup(command)
	command.WaitDelay = 5 * time.Second
	output, err := command.CombinedOutput()
	if err != nil {
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		return nil, fmt.Errorf("LibreOffice не сделал PDF: %w: %s", err, strings.TrimSpace(string(output)))
	}
	// При ошибке в документе soffice завершается успешно, но файла нет.
	pdf, err := os.ReadFile(filepath.Join(dir, "in.pdf"))
	if err != nil {
		return nil, fmt.Errorf("LibreOffice не сделал PDF: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return pdf, nil
}

// fileURL — адрес каталога для LibreOffice: file:///tmp/x, на Windows file:///C:/x.
func fileURL(path string) string {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return (&url.URL{Scheme: "file", Path: path}).String()
}
