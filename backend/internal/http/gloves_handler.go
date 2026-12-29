package httpapi

// Раздел «Перчатки»: разбор файлов поставщика и вагона, сверка, справочник моделей и документы партии.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/gloves"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/tnvedagent"
	"github.com/gin-gonic/gin"
)

const (
	maxGlovesWagonBytes = 20 << 20
	maxGloveCheckRows   = 5000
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
		badRequest(c, "Файл поставщика — только Excel .xlsx", "detail")
		return
	}

	var wagon io.ReaderAt // без файла вагона — именно nil-интерфейс
	var wagonSize int64
	var wagonName string
	file, header, err := c.Request.FormFile("wagon")
	switch {
	case errors.Is(err, http.ErrMissingFile):
	case err != nil:
		badRequest(c, "Файл вагона не прочитан", "wagon")
		return
	default:
		defer file.Close()
		if header.Size > maxGlovesWagonBytes {
			badRequest(c, tooBig, "wagon")
			return
		}
		if name := strings.ToLower(header.Filename); !strings.HasSuffix(name, ".xls") && !strings.HasSuffix(name, ".xlsx") {
			badRequest(c, "Файл вагона — Excel .xls или .xlsx", "wagon")
			return
		}
		wagon, wagonSize, wagonName = file, header.Size, header.Filename
	}

	result, err := s.gloves.Parse(c.Request.Context(), detail, detailHeader.Size, wagon, wagonSize, wagonName)
	if err != nil {
		glovesError(c, err)
		return
	}
	c.JSON(http.StatusOK, result)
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
