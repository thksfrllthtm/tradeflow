package legalacts

import (
	"bytes"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// block — абзац текста или таблица акта в порядке документа.
type block struct {
	text  string // абзац (у таблицы — "")
	table *table
}

// table — таблица с раскрытыми объединениями: grid[строка][колонка] — текст ячейки (ячейка с rowspan/colspan
// повторяется во всех клетках, которые занимает); quotes[строка] — ячейки самой строки <tr> через пробел,
// как они стоят в тексте акта (основа source_quote).
type table struct {
	grid   [][]string
	quotes []string
}

// parseBlocks — абзацы и таблицы верхнего уровня (вложенная таблица — текст своей ячейки).
func parseBlocks(content []byte) []block {
	root, err := html.Parse(bytes.NewReader(content))
	if err != nil {
		return nil
	}
	var blocks []block
	var paragraph strings.Builder
	flush := func() {
		for _, line := range strings.Split(paragraph.String(), "\n") {
			if line = squash(line); line != "" {
				blocks = append(blocks, block{text: line})
			}
		}
		paragraph.Reset()
	}
	var walk func(node *html.Node)
	walk = func(node *html.Node) {
		switch {
		case node.Type == html.TextNode:
			paragraph.WriteString(node.Data)
			return
		case node.Type == html.ElementNode && node.DataAtom == atom.Table:
			flush()
			blocks = append(blocks, block{table: parseTable(node)})
			return
		case node.Type == html.ElementNode && (node.DataAtom == atom.Script || node.DataAtom == atom.Style):
			return
		case node.Type == html.ElementNode && node.DataAtom == atom.Br:
			paragraph.WriteString("\n")
			return
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
		if node.Type == html.ElementNode && blockElement(node.DataAtom) {
			paragraph.WriteString("\n")
		}
	}
	walk(root)
	flush()
	return blocks
}

func blockElement(tag atom.Atom) bool {
	switch tag {
	case atom.P, atom.Div, atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6, atom.Li, atom.Article, atom.Section, atom.Blockquote:
		return true
	}
	return false
}

// parseTable — строки таблицы с раскрытыми rowspan/colspan.
func parseTable(node *html.Node) *table {
	result := &table{}
	// pending[колонка] — ячейка, которая ещё занимает строки ниже (rowspan).
	type span struct {
		text string
		rows int
	}
	pending := map[int]span{}
	var rows []*html.Node
	var collect func(*html.Node)
	collect = func(n *html.Node) {
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			if child.Type != html.ElementNode {
				continue
			}
			switch child.DataAtom {
			case atom.Tr:
				rows = append(rows, child)
			case atom.Table:
				// вложенная таблица — внутри ячейки, её строки не строки этой таблицы
			default:
				collect(child)
			}
		}
	}
	collect(node)
	for _, tr := range rows {
		var line []string
		var quote []string
		column := 0
		place := func() {
			for {
				cell, ok := pending[column]
				if !ok {
					return
				}
				line = append(line, cell.text)
				if cell.rows <= 1 {
					delete(pending, column)
				} else {
					pending[column] = span{cell.text, cell.rows - 1}
				}
				column++
			}
		}
		for td := tr.FirstChild; td != nil; td = td.NextSibling {
			if td.Type != html.ElementNode || (td.DataAtom != atom.Td && td.DataAtom != atom.Th) {
				continue
			}
			place()
			text := cellText(td)
			if text != "" {
				quote = append(quote, text)
			}
			colspan, rowspan := spanAttr(td, "colspan"), spanAttr(td, "rowspan")
			for range colspan {
				line = append(line, text)
				if rowspan > 1 {
					pending[column] = span{text, rowspan - 1}
				}
				column++
			}
		}
		place()
		// Хвост объединений справа, если строка короче.
		for {
			if _, ok := pending[column]; !ok {
				break
			}
			place()
		}
		result.grid = append(result.grid, line)
		result.quotes = append(result.quotes, squash(strings.Join(quote, " ")))
	}
	return result
}

// cellText — текст ячейки: строки (<br>, абзацы) через "\n", пробелы схлопнуты в каждой строке.
func cellText(node *html.Node) string {
	var builder strings.Builder
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		switch {
		case n.Type == html.TextNode:
			builder.WriteString(n.Data)
			return
		case n.Type == html.ElementNode && n.DataAtom == atom.Br:
			builder.WriteString("\n")
			return
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
		if n.Type == html.ElementNode && (blockElement(n.DataAtom) || n.DataAtom == atom.Tr) {
			builder.WriteString("\n")
		}
	}
	walk(node)
	var lines []string
	for _, line := range strings.Split(builder.String(), "\n") {
		if line = squash(line); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}

func spanAttr(node *html.Node, name string) int {
	for _, attr := range node.Attr {
		if attr.Key == name {
			value := 0
			for _, r := range attr.Val {
				if r < '0' || r > '9' {
					break
				}
				value = value*10 + int(r-'0')
			}
			if value > 0 && value <= 50 {
				return value
			}
		}
	}
	return 1
}

// PlainText — текст акта для проверки цитат: абзацы и ячейки таблиц (по строкам) через перевод строки.
func PlainText(content []byte) string {
	var builder strings.Builder
	for _, b := range parseBlocks(content) {
		if b.table == nil {
			builder.WriteString(b.text)
			builder.WriteString("\n")
			continue
		}
		for _, quote := range b.table.quotes {
			builder.WriteString(quote)
			builder.WriteString("\n")
		}
	}
	return builder.String()
}

// squash — пробелы (включая неразрывные и переводы строк) схлопнуты в один.
func squash(value string) string { return strings.Join(strings.Fields(value), " ") }
