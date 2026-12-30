package httpapi

// Раздел «Перчатки»: разбор файлов поставщика и вагона, сверка, справочник моделей и документы партии.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"net/url"
	"path"
	"strings"
	"unicode"

	"github.com/east-trans-logistic/import-calculator/backend/internal/repository"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/gloves"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/tnvedagent"
	"github.com/gin-gonic/gin"
)

const (
	maxGlovesWagonBytes = 20 << 20
	maxGloveCheckRows   = 5000
	// Исходный файл, который хранится вместе с партией.
	maxGloveStoredFileBytes = 64 << 20

	wrongDetailFile = "Файл поставщика — только Excel .xlsx"
	wrongWagonFile  = "Файл вагона — Excel .xls или .xlsx"
)

// glovesVision — основная модель агента для подсказок по фото, вне дневного лимита агента. Берётся при каждом
// вызове: администратор меняет роли и модели на ходу.
type glovesVision struct{ agent *tnvedagent.TNVEDAgentService }

func (v glovesVision) AskJSONImages(ctx context.Context, system, user string, images []string) (string, error) {
	model := v.agent.SlotModel(!v.agent.ModelRoles().Swapped, "")
	if !model.Configured() || !model.Vision() {
		return "", errors.New("основная модель агента не смотрит фото")
	}
	return model.AskJSONImages(ctx, system, user, images)
}

// glovesError — ошибка проверки 400, прочее 500 (причина — в лог).
func glovesError(c *gin.Context, err error) {
	var validation *service.ValidationError
	if errors.As(err, &validation) {
		badRequest(c, validation.Message, validation.Field)
		return
	}
	log.Printf("gloves: %s: %v", c.FullPath(), err)
	internalError(c)
}

// parseGloves — multipart: detail (.xlsx поставщика) и, если есть, wagon (.xls или .xlsx вагона).
func (s *Server) parseGloves(c *gin.Context) {
	// Запас 1 МБ — на заголовки и границы multipart.
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, goods.MaxGoodsXLSXBytes+maxGlovesWagonBytes+(1<<20))
	tooBig := fmt.Sprintf("Файл поставщика — до %d МБ, файл вагона — до %d МБ", goods.MaxGoodsXLSXBytes>>20, maxGlovesWagonBytes>>20)
	detail, detailHeader, err := c.Request.FormFile("detail")
	if err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			badRequest(c, tooBig, "detail")
			return
		}
		badRequest(c, "Загрузите файл поставщика", "detail")
		return
	}
	defer detail.Close()
	if detailHeader.Size > goods.MaxGoodsXLSXBytes {
		badRequest(c, tooBig, "detail")
		return
	}
	if !strings.HasSuffix(strings.ToLower(detailHeader.Filename), ".xlsx") {
		badRequest(c, wrongDetailFile, "detail")
		return
	}

	var wagon io.ReaderAt // без файла вагона — именно nil-интерфейс
	var wagonSize int64
	var wagonName string
	file, header, ok := glovesWagonFile(c, tooBig)
	if !ok {
		return
	}
	if file != nil {
		defer file.Close()
		wagon, wagonSize, wagonName = file, header.Size, header.Filename
	}

	result, err := s.gloves.Parse(c.Request.Context(), detail, detailHeader.Size, wagon, wagonSize, wagonName)
	if err != nil {
		glovesError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

// glovesWagonFile — файл вагона из поля wagon; nil — поля нет. false — файл не подходит, ответ 400 уже отправлен.
func glovesWagonFile(c *gin.Context, tooBig string) (multipart.File, *multipart.FileHeader, bool) {
	file, header, err := c.Request.FormFile("wagon")
	var limit *http.MaxBytesError
	switch {
	case errors.Is(err, http.ErrMissingFile):
		return nil, nil, true
	case errors.As(err, &limit):
		badRequest(c, tooBig, "wagon")
		return nil, nil, false
	case err != nil:
		badRequest(c, "Файл вагона не прочитан", "wagon")
		return nil, nil, false
	}
	message := ""
	if header.Size > maxGlovesWagonBytes {
		message = tooBig
	} else if !isWagonFileName(header.Filename) {
		message = wrongWagonFile
	}
	if message != "" {
		file.Close()
		badRequest(c, message, "wagon")
		return nil, nil, false
	}
	return file, header, true
}

func isWagonFileName(name string) bool {
	name = strings.ToLower(name)
	return strings.HasSuffix(name, ".xls") || strings.HasSuffix(name, ".xlsx")
}

// parseGlovesWagon — multipart: wagon (.xls или .xlsx). Только файл вагона, без файла поставщика.
func (s *Server) parseGlovesWagon(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxGlovesWagonBytes+(1<<20))
	file, header, ok := glovesWagonFile(c, fmt.Sprintf("Файл вагона — до %d МБ", maxGlovesWagonBytes>>20))
	if !ok {
		return
	}
	if file == nil {
		badRequest(c, "Загрузите файл вагона", "wagon")
		return
	}
	defer file.Close()
	wagon, err := gloves.ParseWagon(file, header.Size, header.Filename)
	if err != nil {
		glovesError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"wagon": wagon})
}

// checkGloves сверяет строки партии с файлом вагона.
func (s *Server) checkGloves(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
	var body struct {
		Rows  []gloves.CheckRow `json:"rows"`
		Wagon *gloves.Wagon     `json:"wagon"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "Проверьте строки партии", "")
		return
	}
	if body.Wagon == nil {
		badRequest(c, "Загрузите файл вагона", "wagon")
		return
	}
	if len(body.Rows) > maxGloveCheckRows {
		badRequest(c, fmt.Sprintf("В партии не может быть больше %d строк", maxGloveCheckRows), "rows")
		return
	}
	warnings, err := gloves.Check(body.Rows, *body.Wagon)
	if err != nil {
		glovesError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"warnings": warnings})
}

// saveGloveModels записывает подтверждённые модели в справочник перчаток: 204.
func (s *Server) saveGloveModels(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
	var body struct {
		Models []gloves.ModelInput `json:"models"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "Проверьте модели перчаток", "")
		return
	}
	if err := s.gloves.SaveModels(c.Request.Context(), currentUser(c).ID, body.Models); err != nil {
		glovesError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// gloveDocuments считает смету и отдаёт архив документов партии. PDF спецификации не получился — архив без него и
// заголовок X-Gloves-Pdf: missing — на сервере нет LibreOffice, failed — LibreOffice не справился.
func (s *Server) gloveDocuments(c *gin.Context) {
	// Тело то же, что у exportGoods: строки могут нести фото.
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<20)
	var input goods.GoodsCalculationInput
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Проверьте данные расчёта", "")
		return
	}
	ctx := c.Request.Context()
	result, err := s.goods.Calculate(ctx, input)
	if err != nil {
		glovesError(c, err)
		return
	}
	batch, err := gloves.DocInputFromCalculation(input, result)
	if err != nil {
		glovesError(c, err)
		return
	}
	files, err := gloves.BuildDocuments(batch)
	if err != nil {
		glovesError(c, err)
		return
	}
	pdf, err := specPDF(ctx, files, batch.Number)
	switch {
	case errors.Is(err, gloves.ErrNoConverter):
		c.Header("X-Gloves-Pdf", "missing")
	case err != nil:
		log.Printf("gloves: PDF спецификации: %v", err)
		c.Header("X-Gloves-Pdf", "failed")
	default:
		files = append(files, gloves.File{Name: gloves.SpecPDFName(batch.Number), Data: pdf})
	}
	archive, err := gloves.ZipFiles(files)
	if err != nil {
		glovesError(c, err)
		return
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="gloves.zip"; filename*=UTF-8''%s`, url.PathEscape(batch.Number+".zip")))
	c.Data(http.StatusOK, "application/zip", archive)
}

// specPDF — PDF из спецификации Word среди файлов партии.
func specPDF(ctx context.Context, files []gloves.File, number string) ([]byte, error) {
	name := "Спецификация " + number + ".docx"
	for _, file := range files {
		if file.Name == name {
			return gloves.ConvertToPDF(ctx, file.Data)
		}
	}
	return nil, fmt.Errorf("нет файла «%s»", name)
}

// listGloveBatches — сохранённые партии: сотруднику — свои, администратору — все.
func (s *Server) listGloveBatches(c *gin.Context) {
	batches, err := s.goodsEstimates.GloveBatches(c.Request.Context(), estimateScope(c))
	if err != nil {
		glovesError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"batches": batches})
}

// gloveBatchID — id партии из адреса, доступной сотруднику. Чужая смета, смета без блока gloves и отсутствующая — 404;
// false — ответ уже отправлен. Без этой проверки к файлам партии не обращаться.
func (s *Server) gloveBatchID(c *gin.Context) (int64, bool) {
	id, ok := goodsEstimateID(c)
	if !ok {
		return 0, false
	}
	err := s.goodsEstimates.CheckGloveBatch(c.Request.Context(), id, estimateScope(c))
	return id, handleGoodsEstimateError(c, err)
}

func (s *Server) listGloveFiles(c *gin.Context) {
	id, ok := s.gloveBatchID(c)
	if !ok {
		return
	}
	files, err := s.goodsEstimates.GloveFiles(c.Request.Context(), id)
	if err != nil {
		glovesError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"files": files})
}

// saveGloveFiles — multipart: detail (.xlsx) и/или wagon (.xls, .xlsx): 204. Прежний файл того же вида заменяется.
func (s *Server) saveGloveFiles(c *gin.Context) {
	id, ok := s.gloveBatchID(c)
	if !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2*maxGloveStoredFileBytes+(1<<20))
	var files []repository.GloveBatchFile
	for _, field := range []struct{ kind, title string }{{"detail", "Файл поставщика"}, {"wagon", "Файл вагона"}} {
		tooBig := fmt.Sprintf("больше %d МБ вместе с партией не сохраняется", maxGloveStoredFileBytes>>20)
		file, header, err := c.Request.FormFile(field.kind)
		var limit *http.MaxBytesError
		switch {
		case errors.Is(err, http.ErrMissingFile):
			continue
		case errors.As(err, &limit): // запрос больше двух файлов: какой из них велик, неизвестно
			badRequest(c, "Файл "+tooBig, "")
			return
		case err != nil:
			badRequest(c, field.title+" не прочитан", field.kind)
			return
		}
		defer file.Close()
		if header.Size > maxGloveStoredFileBytes {
			badRequest(c, field.title+" "+tooBig, field.kind)
			return
		}
		if field.kind == "detail" && !strings.HasSuffix(strings.ToLower(header.Filename), ".xlsx") {
			badRequest(c, wrongDetailFile, field.kind)
			return
		}
		if field.kind == "wagon" && !isWagonFileName(header.Filename) {
			badRequest(c, wrongWagonFile, field.kind)
			return
		}
		data := make([]byte, header.Size)
		if _, err := io.ReadFull(file, data); err != nil {
			badRequest(c, field.title+" не прочитан", field.kind)
			return
		}
		files = append(files, repository.GloveBatchFile{EstimateID: id, Kind: field.kind, Name: storedFileName(header.Filename), Size: header.Size, Data: data})
	}
	if len(files) == 0 {
		badRequest(c, "Загрузите файл поставщика или файл вагона", "detail")
		return
	}
	if err := s.goodsEstimates.SaveGloveFiles(c.Request.Context(), files); err != nil {
		glovesError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// storedFileName — имя файла без пути и управляющих символов (их и битый UTF-8 не примет база), до 255 символов.
func storedFileName(name string) string {
	name = path.Base(strings.ReplaceAll(name, `\`, "/"))
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	// Обрезается основа имени, расширение остаётся: по нему выбирается тип файла при скачивании.
	extension := path.Ext(name)
	base := []rune(strings.TrimSuffix(name, extension))
	return string(base[:min(len(base), max(255-len([]rune(extension)), 0))]) + extension
}

// downloadGloveFile отдаёт исходный файл партии: kind — detail или wagon.
func (s *Server) downloadGloveFile(c *gin.Context) {
	id, ok := s.gloveBatchID(c)
	if !ok {
		return
	}
	kind := c.Param("kind")
	err := repository.ErrNotFound
	var file repository.GloveBatchFile
	if kind == "detail" || kind == "wagon" {
		file, err = s.goodsEstimates.GloveFile(c.Request.Context(), id, kind)
	}
	if errors.Is(err, repository.ErrNotFound) {
		c.JSON(http.StatusNotFound, gin.H{"error": gin.H{"message": "Файл не сохранён вместе с партией"}})
		return
	}
	if err != nil {
		glovesError(c, err)
		return
	}
	extension := strings.ToLower(path.Ext(file.Name))
	contentType := "application/octet-stream"
	switch extension {
	case ".xlsx":
		contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	case ".xls":
		contentType = "application/vnd.ms-excel"
	default:
		extension = ""
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="%s%s"; filename*=UTF-8''%s`, kind, extension, url.PathEscape(file.Name)))
	c.Data(http.StatusOK, contentType, file.Data)
}
