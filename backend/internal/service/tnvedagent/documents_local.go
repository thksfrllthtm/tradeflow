package tnvedagent

// «Документы для ввоза» из локальной базы нормативных актов (TNVED_DOCUMENTS_SOURCE=local): вместо справки
// tnved.info и общей базы — позиции действующих редакций перечней (legalacts.Lookup), по заданию на акт, и
// текст акта из базы. Дальше всё как обычно: под-агенты, finish с проверкой цитат, сборка итога, тень.

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/east-trans-logistic/import-calculator/backend/internal/service/directory"
	"github.com/east-trans-logistic/import-calculator/backend/internal/service/legalacts"
)

// localAct — задание по акту локальной базы и текст его действующей редакции.
type localAct struct {
	task documentsTask
	page directory.WebPage
}

// localDocuments — задания по коду из локальной базы на сегодня.
func (s *TNVEDAgentService) localDocuments(ctx context.Context, code, description string) ([]localAct, error) {
	matches, err := legalacts.Lookup(ctx, s.repository, code, time.Now())
	if err != nil {
		return nil, fmt.Errorf("локальная база актов: %w", err)
	}
	texts := map[int64]string{}
	for _, match := range matches {
		if _, ok := texts[match.RevisionID]; ok {
			continue
		}
		content, err := s.repository.LegalActRevisionContent(ctx, match.RevisionID)
		if err != nil {
			return nil, fmt.Errorf("локальная база актов, редакция %d: %w", match.RevisionID, err)
		}
		texts[match.RevisionID] = legalacts.PlainText([]byte(content))
	}
	acts := localTasks(matches, texts)
	for _, match := range legalacts.MarketMatches(code, description, time.Now()) {
		content, err := s.repository.LegalActContentByCode(ctx, match.Regulation.AdiletCode)
		if err != nil {
			return nil, fmt.Errorf("локальная база актов, %s: %w", match.Regulation.TR, err)
		}
		acts = append(acts, marketTask(match, legalacts.PlainText([]byte(content))))
	}
	return acts, nil
}

// marketTask — задание по регламенту без таможенного перечня: под-агент решает, попадает ли товар в область
// применения; «нужно» по нему программа превращает в «для обращения на рынке» (capLocal).
func marketTask(match legalacts.MarketMatch, text string) localAct {
	regulation := match.Regulation
	address := legalacts.AdiletDoc + regulation.AdiletCode
	title := regulation.TR + " «" + regulation.Title + "»"
	codes := formatCodePrefix(match.Code.Code) + " — область применения регламента (не таможенный перечень)"
	if match.Code.Code == "" {
		codes = "по описанию товара (" + strings.Join(regulation.Keywords, " | ") + ") — область применения регламента (не таможенный перечень)"
	}
	var notes []string
	switch {
	case regulation.NotInForce:
		notes = append(notes, "регламент ещё не вступил, дата не установлена — пока не действует")
	case match.Upcoming:
		notes = append(notes, "регламент вступает с "+regulation.ValidFrom+" — пока не действует")
	}
	if match.Deeper {
		notes = append(notes, "позиция глубже кода запроса — решает полный код")
	}
	if match.Code.Code != "" && !match.Code.FromText {
		notes = append(notes, "кода в тексте регламента нет — отнесено по описанию объектов: "+match.Code.Basis)
	}
	body := "Таможенного перечня к регламенту нет: по Порядку, утв. Решением Совета ЕЭК № 130, при таможенном оформлении документ не подтверждается. Если товар в области применения — мера нужна для обращения на рынке (applies yes: программа отметит её «для рынка»)."
	if regulation.ScopeQuote != "" {
		body += "\nОбласть применения: «" + regulation.ScopeQuote + "»"
	}
	position := actMatch{
		act: directory.WebLink{URL: address, Text: title}, heading: "Область применения", product: regulation.ScopeQuote, codes: codes,
		note: strings.Join(notes, "; "), partial: true, quote: regulation.ScopeQuote,
	}
	return localAct{
		task: documentsTask{label: documentsTaskLabel(regulation.TR), title: title, url: address, body: body, local: true, market: true, positions: []actMatch{position}},
		page: directory.WebPage{URL: address, Title: title, Text: text},
	}
}

// localTasks — по заданию на акт (в порядке совпадений): позиции с цитатами, в описании — вид меры, документ,
// орган и сроки.
func localTasks(matches []legalacts.Match, texts map[int64]string) []localAct {
	var acts []localAct
	index := map[string]int{}
	for _, match := range matches {
		address := legalacts.AdiletDoc + match.AdiletCode
		position, ok := index[address]
		if !ok {
			title := firstNonEmpty(match.OfficialName, match.ActTitle)
			if match.ActTitle != "" && match.ActTitle != title {
				title += " (" + match.ActTitle + ")"
			}
			position = len(acts)
			index[address] = position
			acts = append(acts, localAct{
				task: documentsTask{label: documentsTaskLabel(match.ActTitle + " " + match.OfficialName), title: title, url: address, local: true,
					warningOnly: match.MeasureType == "specific_goods"},
				page: directory.WebPage{URL: address, Title: title, Text: texts[match.RevisionID]},
			})
		}
		link := directory.WebLink{URL: address, Text: acts[position].task.title}
		acts[position].task.positions = append(acts[position].task.positions, localPosition(match, link))
	}
	for position := range acts {
		task := &acts[position].task
		task.body = localBody(task.positions)
		task.weak = true
		for _, match := range task.positions {
			task.weak = task.weak && match.partial
		}
	}
	return acts
}

// localPosition — строка перечня как позиция для под-агента.
func localPosition(match legalacts.Match, link directory.WebLink) actMatch {
	codes := formatCodePrefix(match.CodePrefix)
	if match.IsPartial {
		codes = "из " + codes
	}
	var notes []string
	switch match.Status {
	case legalacts.StatusUpcoming:
		notes = append(notes, "вступает с "+match.ValidFrom.Format("02.01.2006")+" — пока не действует")
	case legalacts.StatusExtended:
		notes = append(notes, "срок по расчёту истёк "+match.ValidTo.Format("02.01.2006")+" — проверить продление")
	default:
		if match.ValidFrom != nil {
			notes = append(notes, "с "+match.ValidFrom.Format("02.01.2006"))
		}
		if match.ValidTo != nil {
			notes = append(notes, "по "+match.ValidTo.Format("02.01.2006"))
		}
	}
	if match.Deeper {
		notes = append(notes, "позиция глубже кода запроса — решает полный код")
	}
	if len(match.Except) > 0 {
		var excluded []string
		for _, code := range match.Except {
			excluded = append(excluded, formatCodePrefix(code))
		}
		notes = append(notes, "кроме "+strings.Join(excluded, ", "))
	}
	if match.Issuer != nil {
		notes = append(notes, "выдаёт: "+match.Issuer.Issuer+" ("+match.Issuer.Basis+")")
	}
	if match.NeedsReview {
		note := "код прошлой редакции ТН ВЭД — сверить"
		if len(match.SuggestedCodes) > 0 && match.SuggestionStatus != "rejected" {
			var suggested []string
			for _, code := range match.SuggestedCodes {
				suggested = append(suggested, formatCodePrefix(code))
			}
			note += "; предложен новый код " + strings.Join(suggested, ", ") + " (" + match.SuggestionSource + "), не подтверждён администратором"
		}
		notes = append(notes, note)
	}
	return actMatch{
		act: link, kind: localKind(match.RequiredDoc), heading: match.SectionRef, product: match.ItemText, codes: codes,
		document: firstNonEmpty(match.DocText, match.RequiredDoc), note: strings.Join(notes, "; "),
		partial: match.IsPartial || match.Deeper || len(match.CodePrefix) == 2 || match.NeedsReview, quote: match.SourceQuote,
	}
}

// localBody — что за меры в акте: документы строк и органы (без повторов).
func localBody(positions []actMatch) string {
	var docs, notes []string
	seenDoc, seenNote := map[string]bool{}, map[string]bool{}
	for _, position := range positions {
		if position.document != "" && !seenDoc[position.document] {
			seenDoc[position.document] = true
			docs = append(docs, position.document)
		}
		for _, note := range strings.Split(position.note, "; ") {
			if strings.HasPrefix(note, "выдаёт: ") && !seenNote[note] {
				seenNote[note] = true
				notes = append(notes, strings.TrimPrefix(note, "выдаёт: "))
			}
		}
	}
	body := "Мера по перечню: " + strings.Join(docs, "; ")
	if len(notes) > 0 {
		body += "\nКто выдаёт документ: " + strings.Join(notes, "; ")
	}
	return body
}

func localKind(requiredDoc string) string {
	switch requiredDoc {
	case "СС", "СС/ДС":
		return documentKindCertificate
	case "ДС":
		return documentKindDeclaration
	case "СГР":
		return documentKindRegistration
	}
	return documentKindOther
}

// formatCodePrefix — «8517620009» → «8517 62 000 9», «851762» → «8517 62», «85» → «85».
func formatCodePrefix(code string) string {
	var parts []string
	start := 0
	for _, end := range []int{4, 6, 9, 10} {
		if len(code) <= start {
			break
		}
		parts = append(parts, code[start:min(end, len(code))])
		start = end
	}
	return strings.Join(parts, " ")
}

// capLocal — ответ под-агента по акту локальной базы со слабыми позициями (weak) или рекомендательными
// кодами (warningOnly): «нужно» становится «возможно», в требовании — почему. Решение о «нужно» по такому
// акту — за сотрудником по описанию товара.
func capLocal(task documentsTask, result *AgentResult) {
	if result == nil || !task.local {
		return
	}
	if task.market {
		const reason = "Нужно для обращения на рынке — при таможенном оформлении не подтверждается (нет таможенного перечня по Порядку № 130)."
		for index := range result.Documents {
			document := &result.Documents[index]
			if document.Kind == documentKindConditional {
				continue
			}
			if document.Applies == "yes" {
				document.Applies = "market"
			}
			if document.Applies != "no" && !strings.Contains(document.Requirement, reason) {
				document.Requirement = strings.TrimSpace(reason + " " + document.Requirement)
			}
		}
		return
	}
	if !task.weak && !task.warningOnly {
		return
	}
	reason := "Код попадает в перечень только позицией «из …», группой (2 знака), более общим кодом или кодом прошлой редакции — сверьте описание товара с позицией перечня."
	if task.warningOnly {
		reason = "Предупреждение: коды ТН ВЭД в Контрольном списке рекомендательные, отнесение к специфическим товарам решают технические параметры."
	}
	for index := range result.Documents {
		document := &result.Documents[index]
		if document.Applies == "yes" {
			document.Applies = "maybe"
		}
		if document.Applies == "maybe" && !strings.Contains(document.Requirement, reason) {
			document.Requirement = strings.TrimSpace(reason + " " + document.Requirement)
		}
	}
}
