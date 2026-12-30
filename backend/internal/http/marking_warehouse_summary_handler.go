package httpapi

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
)

// warehouseSummaryRoutes — склад: плашки и итоги, «зависло».
func (s *Server) warehouseSummaryRoutes(routes *gin.RouterGroup) {
	routes.GET("/summary", s.warehouseSummary)
	routes.GET("/stuck", s.warehouseStuck)
}

// warehouseSummary — где коды сейчас и итоги месяца month ("2026-12"; пусто — текущий) по клиентам (by пусто или client) или
// импортёрам (importer).
func (s *Server) warehouseSummary(c *gin.Context) {
	by := c.Query("by")
	if by != "" && by != "client" && by != "importer" {
		badRequest(c, "Итоги считаются по клиентам или импортёрам", "by")
		return
	}
	summary, err := s.warehouse.Summary(c.Request.Context(), c.Query("month"), by == "importer", time.Now())
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, summary)
}

// warehouseStuck — что зависло дольше срока.
func (s *Server) warehouseStuck(c *gin.Context) {
	rows, err := s.warehouse.Stuck(c.Request.Context(), time.Now())
	if err != nil {
		markingError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"rows": rows})
}
