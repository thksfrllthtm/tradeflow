package httpapi

import "github.com/gin-gonic/gin"

// registerWarehouseRoutes — «Склад маркировок» (/api/marking/warehouse/…): только администратор.
func (s *Server) registerWarehouseRoutes(router *gin.Engine) {
	routes := router.Group("/api/marking/warehouse", s.requireUser, s.requireAdmin)
	s.warehouseSummaryRoutes(routes)
	s.warehouseRecordsRoutes(routes)
}
