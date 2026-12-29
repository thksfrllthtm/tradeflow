// Package gloves готовит документы партии перчаток: читает файл поставщика (手套明细) и файл
// вагона, сверяет их, подставляет наименование и код по справочнику моделей и заполняет шаблоны
// инвойса, «Марки», спецификации и транспортных расходов. Цены партии считает раздел «Сметы
// товаров»: сюда они приходят уже готовыми.
package gloves

import (
	"time"

	"github.com/shopspring/decimal"
)

// NameCode — наименование для документов и его код ТН ВЭД.
type NameCode struct {
	Name string `json:"name"`
	Code string `json:"code"`
}

// DetailRow — строка файла поставщика (手套明细).
type DetailRow struct {
	No            string          // 序号 как в файле: у поставщика бывает с пропусками
	Model         string          // 品类
	Places        decimal.Decimal // 件数
	PairsPerPlace decimal.Decimal // 双数/件
	Pairs         decimal.Decimal // мест × пар в месте: считает программа, не формула файла
	PlaceKg       decimal.Decimal // 单件重量/kg
	GrossKg       decimal.Decimal // мест × вес места: считает программа
	PackText      string          // текст в колонке 包装图片 («HUALU», «无品牌»), бывает пустым
	GlovePhoto    []byte          // фото из колонки 手套图片 (JPG или PNG); nil — фото нет
	PackPhoto     []byte          // фото из колонки 包装图片
}

// Detail — разобранный файл поставщика.
type Detail struct {
	Rows     []DetailRow
	Warnings []string // расхождения внутри файла: его итог или формулы против посчитанного программой
}

// Group — группа товаров файла вагона.
type Group string

const (
	GroupCotton  Group = "cotton"  // 线手套
	GroupCoated  Group = "coated"  // 挂胶手套
	GroupRubber  Group = "rubber"  // 乳胶手套
	GroupLeather Group = "leather" // 电焊手套
)

// WagonLine — строка файла вагона: группа или «итого».
type WagonLine struct {
	Group   Group           `json:"group"` // пусто — группа не распознана или это «итого»
	Name    string          `json:"name"`
	Places  decimal.Decimal `json:"places"`
	Pairs   decimal.Decimal `json:"pairs"`
	GrossKg decimal.Decimal `json:"grossKg"`
}

// Wagon — разобранный файл вагона.
type Wagon struct {
	Lines []WagonLine `json:"lines"`
	Total *WagonLine  `json:"total"` // строка «итого»; nil — её нет
}

// CheckRow — строка партии для сверки с файлом вагона.
type CheckRow struct {
	Code    string          `json:"code"`
	Places  decimal.Decimal `json:"places"`
	Pairs   decimal.Decimal `json:"pairs"`
	GrossKg decimal.Decimal `json:"grossKg"`
}

// Suggestion — подсказка ИИ для модели, которой нет в справочнике.
type Suggestion struct {
	Name string `json:"name"`
	Code string `json:"code"`
	Why  string `json:"why"`
}

// ParsedRow — строка партии для страницы «Перчатки».
type ParsedRow struct {
	No            string          `json:"no"`
	Model         string          `json:"model"`
	Places        decimal.Decimal `json:"places"`
	PairsPerPlace decimal.Decimal `json:"pairsPerPlace"`
	Pairs         decimal.Decimal `json:"pairs"`
	PlaceKg       decimal.Decimal `json:"placeKg"`
	GrossKg       decimal.Decimal `json:"grossKg"`
	PackText      string          `json:"packText"`
	Brand         string          `json:"brand"`                // текст упаковки; «无品牌» и «无» — пусто; без текста — марка модели из справочника
	SavedBrand    string          `json:"savedBrand"`           // марка модели в справочнике; у новой модели пусто
	Name          string          `json:"name"`                 // из справочника; у новой модели пусто
	Code          string          `json:"code"`                 // из справочника; у новой модели пусто
	Known         bool            `json:"known"`                // модель есть в справочнике
	Suggestion    *Suggestion     `json:"suggestion,omitempty"` // только у новой модели и только если ИИ ответил
	GlovePhoto    string          `json:"glovePhoto"`           // уменьшенное фото, data URL; пусто — фото нет
	PackPhoto     string          `json:"packPhoto"`
}

// ParseResult — ответ на загрузку двух файлов.
type ParseResult struct {
	Rows     []ParsedRow `json:"rows"`
	Names    []NameCode  `json:"names"`    // из чего выбирать наименование: образец и справочник
	Wagon    *Wagon      `json:"wagon"`    // nil — файл вагона не загружен
	Warnings []string    `json:"warnings"` // расхождения внутри файла поставщика
}

// ModelInput — подтверждённая сотрудником модель для справочника.
type ModelInput struct {
	Model string `json:"model"`
	Name  string `json:"name"`
	Code  string `json:"code"`
	Brand string `json:"brand"`
}

// DocItem — строка документов партии. Цена и сумма — из расчёта сметы.
type DocItem struct {
	Name    string
	Code    string
	Brand   string
	Pairs   decimal.Decimal
	Places  decimal.Decimal
	GrossKg decimal.Decimal
	NetKg   decimal.Decimal
	Price   decimal.Decimal // USD за пару
	Sum     decimal.Decimal // USD
}

// DocInput — всё, что нужно для документов партии.
type DocInput struct {
	Number             string // «GL-61»
	Date               time.Time
	Wagon              string // пусто — номера вагона ещё нет, место в документах остаётся пустым
	DeliveryUSD        decimal.Decimal
	CashUSD            decimal.NullDecimal // касса; нет — ячейки блока «Марки» остаются пустыми
	UsdKzt             decimal.NullDecimal // курс на день оформления
	CustomsPaymentsKZT decimal.NullDecimal // растаможка к оплате из расчёта сметы
	Items              []DocItem
}

// File — готовый файл партии.
type File struct {
	Name string
	Data []byte
}
