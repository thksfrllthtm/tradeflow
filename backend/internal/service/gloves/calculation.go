package gloves

import (
	"fmt"
	"strings"
	"time"

	"github.com/shopspring/decimal"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/goods"
)

// DocInputFromCalculation собирает данные документов партии из посчитанной сметы. Числа берутся как есть:
// документы показывают то, что посчитала смета.
func DocInputFromCalculation(input goods.GoodsCalculationInput, result goods.GoodsCalculationResult) (DocInput, error) {
	batch := input.Gloves
	if batch == nil {
		return DocInput{}, invalid("gloves", "У сметы нет данных партии перчаток")
	}
	date, err := time.Parse("2006-01-02", strings.TrimSpace(batch.InvoiceDate))
	if err != nil {
		return DocInput{}, invalid("invoiceDate", "Укажите дату инвойса в формате ГГГГ-ММ-ДД")
	}
	// У строк результата нет id: расчёт возвращает их по одной на строку ввода, в том же порядке.
	if len(result.Items) != len(input.Items) {
		return DocInput{}, fmt.Errorf("строк в расчёте %d, в смете %d", len(result.Items), len(input.Items))
	}
	out := DocInput{Number: strings.TrimSpace(batch.Number), Wagon: strings.TrimSpace(batch.Wagon), Date: date}
	for i, row := range result.Items {
		if row.Excluded {
			continue
		}
		item := DocItem{Name: input.Items[i].Name, Code: row.Code, Brand: batch.Brands[input.Items[i].ID]}
		// Цена и стоимость именно в USD: PairPrice и GoodsCost бывают в другой валюте.
		price, cost := optional(row.PairPriceUSD), optional(row.CostUSD)
		if !price.Decimal.IsPositive() || !cost.Decimal.IsPositive() {
			return DocInput{}, invalid("items", "Строка %d: нет цены. Сначала подберите цены под кассу", i+1)
		}
		item.Price, item.Sum = price.Decimal, cost.Decimal
		for _, field := range []struct {
			name, value string
			to          *decimal.Decimal
		}{{"количества пар", row.Pairs, &item.Pairs}, {"количества мест", row.Places, &item.Places},
			{"веса брутто", row.GrossKG, &item.GrossKg}, {"веса нетто", row.NetKG, &item.NetKg}} {
			value := optional(field.value)
			if !value.Valid {
				return DocInput{}, invalid("items", "Строка %d: нет %s", i+1, field.name)
			}
			*field.to = value.Decimal
		}
		out.Items = append(out.Items, item)
	}
	out.DeliveryUSD = optional(result.Totals.TotalDeliveryUSD).Decimal
	if input.ResultTools != nil && input.ResultTools.Budget != nil {
		if cash := optional(input.ResultTools.Budget.Amount); cash.Decimal.IsPositive() {
			out.CashUSD = cash
		}
	}
	out.UsdKzt = optional(result.UsdKzt)
	out.CustomsPaymentsKZT = optional(result.Totals.CustomsPaymentsKZT)
	return out, nil
}

// optional — число из строки сметы; пусто или не число — не задано (Decimal тогда 0).
func optional(text string) decimal.NullDecimal {
	value, err := service.ParseDecimal(text)
	if err != nil {
		return decimal.NullDecimal{}
	}
	return decimal.NewNullDecimal(value)
}
