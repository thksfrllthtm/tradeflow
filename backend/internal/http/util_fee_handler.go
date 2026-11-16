package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/legalacts"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/utilfee"
	"github.com/gin-gonic/gin"
)

// listUtilFee — весь перечень утильсбора, чтобы смотреть без ввода кода.
func (s *Server) listUtilFee(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"edition": utilfee.Edition, "sections": utilfee.List(), "materials": utilfee.Materials})
}

// calculateUtilFee — калькулятор утильсбора: позиции перечня для кода и суммы по заполненным полям.
func (s *Server) calculateUtilFee(c *gin.Context) {
	var input utilfee.Input
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Некорректный запрос", "")
		return
	}
	result, err := utilfee.Calculate(input)
	if err != nil {
		var validation *service.ValidationError
		if errors.As(err, &validation) {
			badRequest(c, validation.Message, validation.Field)
			return
		}
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, result)
}

// calculateUtilFeeRows — таблица утильсбора: строки из Excel (код, брутто, нетто) → суммы по строкам и итог.
func (s *Server) calculateUtilFeeRows(c *gin.Context) {
	var input utilfee.RowsInput
	if err := c.ShouldBindJSON(&input); err != nil {
		badRequest(c, "Некорректный запрос", "")
		return
	}
	result, err := utilfee.CalculateRows(input)
	if err != nil {
		var validation *service.ValidationError
		if errors.As(err, &validation) {
			badRequest(c, validation.Message, validation.Field)
			return
		}
		internalError(c)
		return
	}
	c.JSON(http.StatusOK, result)
}

// utilFeeSources — редакции приказов утильсбора на adilet против тех, по которым заполнены ставки (страница
// «Обновление данных», администратор); ?fresh=1 — спросить adilet заново.
func (s *Server) utilFeeSources(c *gin.Context) {
	acts, checkedAt := utilfee.WatchCached(c.Request.Context(), actRevision, c.Query("fresh") == "1")
	c.JSON(http.StatusOK, gin.H{"acts": acts, "checkedAt": checkedAt.UTC().Format(time.RFC3339)})
}

// actRevision — дата сводной редакции акта на adilet (при сбое API — zakon.uchet.kz), до 60 секунд.
func actRevision(ctx context.Context, code string) (time.Time, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	revision, err := (legalacts.Source{}).Fetch(ctx, code)
	return revision.RevisionDate, err
}
