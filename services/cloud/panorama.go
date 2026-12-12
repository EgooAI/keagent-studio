package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"
)

var resourceID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,150}$`)
var providerLogID = regexp.MustCompile(`^[a-fA-F0-9-]{16,64}$`)
var providerErrorName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$`)

func digestBytes(b []byte) string { d := sha256.Sum256(b); return hex.EncodeToString(d[:]) }

type providerHTTPError struct {
	fault
	httpStatus, code int
	logID            string
	name             string
	retryAfter       string
}

func (e providerHTTPError) Unwrap() error { return e.fault }

func providerResponseFailure(response *http.Response) providerHTTPError {
	status := response.StatusCode
	message := "云端智能服务暂时繁忙，请稍后重试"
	if status == 429 {
		message = "当前使用人数较多，请稍后重试"
	} else if status == 401 || status == 403 {
		message = "云端智能服务暂不可用，请联系管理员处理"
	}
	err := providerHTTPError{fault: fault{502, message}, httpStatus: status, retryAfter: response.Header.Get("Retry-After")}
	var payload struct {
		Code      json.RawMessage `json:"code"`
		RequestID string          `json:"request_id"`
		Header    struct {
			Code int `json:"code"`
		} `json:"header"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&payload) == nil {
		if err.logID == "" && providerLogID.MatchString(payload.RequestID) {
			err.logID = payload.RequestID
		}
		_ = json.Unmarshal(payload.Code, &err.code)
		_ = json.Unmarshal(payload.Code, &err.name)
		if !providerErrorName.MatchString(err.name) {
			err.name = ""
		}
		if err.code == 0 {
			err.code = payload.Header.Code
		}
	}
	return err
}

func providerBody(ctx context.Context, method, endpoint string, headers http.Header, body []byte, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, fail(422, "供应商请求无效")
	}
	req.Header = headers
	client := providerClient()
	response, err := client.Do(req)
	if err != nil {
		return nil, transportFailure(fail(502, "供应商结果未知，请核对后处理"), err)
	}
	defer response.Body.Close()
	if response.StatusCode/100 != 2 {
		if method == http.MethodPost && response.StatusCode >= 500 {
			return nil, providerStatusFailure(response.StatusCode, fail(502, "供应商提交结果未知，请核对后处理"))
		}
		return nil, providerStatusFailure(response.StatusCode, providerResponseFailure(response))
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		if method == http.MethodPost {
			return nil, transportFailure(fail(502, "供应商提交结果未知，请核对后处理"), err)
		}
		return nil, transportFailure(fail(502, "供应商响应不完整或过大"), err)
	}
	return data, nil
}
func (s *server) panorama(ctx context.Context, a actor, operation string, body []byte) (any, error) {
	var input object
	if json.Unmarshal(body, &input) != nil {
		return nil, fail(400, "参数格式无效")
	}
	switch operation {
	case "script-narration", "script-vision", "script", "framecraft-copy", "tts", "opening-query":
		var err error
		ctx, err = withBillingTask(ctx, input, operation)
		if err != nil {
			return nil, err
		}

	}
	switch operation {
	case "image-submit", "image-query":
		return nil, fail(410, "AI 扩图已移除，请使用原始 VR 全景图")
	case "beike-import":
		return s.fetchBeike(ctx, input)
	case "opening-asr":
		return s.openingASR(ctx, input)
	case "opening-submit":
		return nil, fail(410, "MiniMax 开场生成已停用，请使用本机开场视频")
	case "opening-query":
		return s.queryProductionOpening(ctx, a, input)
	case "mix-save", "mix-resolve":
		return s.factoryMix(ctx, a, input, operation == "mix-save")
	case "capabilities":
		templates := []any{}
		var library object
		if input["bundleCatalog"] == true {
			var err error
			library, err = s.factoryLibrary(ctx, a.UserID)
			if err != nil {
				return nil, err
			}
		} else if input["runtimeOnly"] != true {
			var err error
			templates, err = s.productionTemplates(ctx, input["openingRecipe"] == true)
			if err != nil {
				return nil, err
			}
		}
		if refs, ok := input["templateIds"].([]any); ok {
			selected := map[string]bool{}
			for _, ref := range refs {
				selected[str(ref)] = true
			}
			filtered := templates[:0]
			for _, template := range templates {
				if selected[str(obj(template)["id"])] {
					filtered = append(filtered, template)
				}
			}
			templates = filtered
		}
		services := aiServicesFor(ctx)
		if input["summary"] == true {
			for i, template := range templates {
				item := obj(template)
				summary := pickFields(item, "id", "name", "version", "description")
				summary["config"] = pickFields(obj(obj(item["production"])["config"]), "language", "videoMode", "aspectRatio", "resolution", "rate", "speed", "maxSweep", "design", "cameraMode")
				if obj(obj(item["production"])["opening"]) != nil {
					summary["opening"] = "minimax"
				}
				templates[i] = summary
			}
		}
		caps := object{"templates": templates, "ai": services[0].State == "configured", "bailianTts": qwenSpeechConfigured(ctx), "managedVoices": true, "beike": aiValue(ctx, "BEIKE_ACCESS_TOKEN") != "", "minimaxOpening": false}
		if library != nil {
			fcPackages, err := s.frameCraftPackages(ctx, false)
			if err != nil {
				return nil, err
			}
			version := digestBytes(mustJSON(object{"library": library, "framecraftPackages": fcPackages}))
			caps["catalogVersion"] = version
			// Older desktops cached the version and library without saving the package list.
			caps["framecraftPackages"] = fcPackages
			if input["catalogVersion"] != version {
				caps["library"] = library
			}
		}
		return caps, nil
	case "template":
		if input["latest"] == true {
			bundle, err := currentRecommendation(ctx, s.db, str(input["id"]))
			if err != nil {
				return nil, err
			}
			if bundle != nil {
				if bundle["unavailable"] == true {
					return nil, fail(409, "原搭配没有上架版本，请重新选择")
				}
				return s.factoryMix(ctx, a, bundle, false)
			}
		}
		template, err := s.productionTemplate(ctx, input)
		if err == nil && obj(obj(template["production"])["opening"]) != nil && input["openingRecipe"] != true {
			return nil, fail(409, "此模板需要新版桌面端，请更新后重试")
		}
		return template, err
	case "script-narration", "script-vision":
		template, err := s.jobProductionTemplate(ctx, a, input, true)
		if err != nil {
			return nil, err
		}
		config := obj(obj(template["production"])["config"])
		omitOpening := input["omitOpening"] == true && config["videoMode"] == "avatar"
		var narrationRule string
		var shotCount int
		recipe := obj(template["production"])
		rules := obj(recipe["scriptRules"])
		whole := rules["narrationOnly"] == true
		legacyOpening := template["parts"] == nil && rules["narrationOnly"] == nil && omitOpening && config["design"] == "short-tour" && config["cameraMode"] != "spatial"
		requested := operation == "script-narration" || input["agentNarration"] != nil
		if requested != whole && !(requested && legacyOpening) {
			return nil, fail(422, "文案模板的写稿方式已变化，请刷新后重新生成")
		}
		if operation == "script-narration" && input["images"] != nil {
			return nil, fail(422, "整篇口播只接收房源资料")
		}
		if requested {
			narrationRule = agentNarrationRule(obj(template["production"]))
			if count, ok := input["shotCount"]; ok {
				n := number(count)
				if n < 1 || n > 20 || n != float64(int(n)) {
					return nil, fail(422, "选图数量无效")
				}
				shotCount = int(n)
			} else {
				// Older desktops supplied pictures. Read only their count for the length budget.
				for _, entry := range rows(input["images"]) {
					if kind := str(obj(entry)["kind"]); kind == "photo" || kind == "panorama" {
						shotCount++
					}
				}
				if shotCount < 1 || shotCount > 20 {
					return nil, fail(422, "选图数量无效")
				}
			}
		}
		return s.chargedScript(ctx, a, input, func(chargeCtx context.Context) (any, error) {
			if narrationRule != "" {
				chargeCtx = s.withProviderUsage(chargeCtx, a.UserID, "script_narration")
				rate := number(input["narrationRate"])
				if rate < 0.5 || rate > 2 {
					rate = number(config["rate"])
				}
				return generateAgentNarration(chargeCtx, template, obj(input["property"]), shotCount, str(input["openingText"]), narrationRule, rate, int(number(input["narrationAim"])))
			}
			chargeCtx = s.withProviderUsage(chargeCtx, a.UserID, "script_vision")
			return generateVisionScript(chargeCtx, template, obj(input["property"]), rows(input["images"]), omitOpening, str(input["openingText"]))
		})
	case "framecraft-copy":
		plan, err := buildFrameCraftCopyPlan(obj(input["copyPlan"]))
		if err != nil {
			return nil, err
		}
		if len(obj(input["property"])) == 0 {
			return nil, fail(422, "请提供房源事实")
		}
		if _, ok := input["openingText"].(string); !ok && input["openingText"] != nil {
			return nil, fail(422, "开场白需要文本")
		}
		return s.chargedScript(ctx, a, input, func(chargeCtx context.Context) (any, error) {
			chargeCtx = s.withProviderUsage(chargeCtx, a.UserID, "framecraft_copy")
			return plan.generate(chargeCtx, pickFields(input, "property", "openingText"), input["forReview"] == true)
		})
	case "script":
		expected := rows(input["segments"])
		language := str(input["language"])
		if len(expected) < 3 || len(expected) > 22 || (language != "zh-CN" && language != "en-US") {
			return nil, fail(422, "文案段落或语言无效")
		}
		instruction := "你是房产视频编导。仅使用输入房源事实和人工标注的空间说明，不编造学区、产权、朝向、收益。按输入模板改写。输出语言 " + language + "。只输出 JSON 数组，每项包含 id 和 text，id和顺序与输入segments一致。"
		if obj(expected[0])["id"] == "opening" {
			instruction += "开场宜在15秒内读完。"
		} else {
			instruction += "从第一个房源空间开始讲解，不写开场介绍。"
		}
		return s.chargedScript(ctx, a, input, func(chargeCtx context.Context) (any, error) {
			chargeCtx = s.withProviderUsage(chargeCtx, a.UserID, "script")
			content, err := generateWithInstruction(chargeCtx, input, instruction)
			if err != nil {
				return nil, fail(502, err.Error())
			}
			content = strings.TrimSpace(content)
			content = strings.TrimPrefix(content, "```json")
			content = strings.TrimPrefix(content, "```")
			content = strings.TrimSuffix(strings.TrimSpace(content), "```")
			var segments []object
			if json.Unmarshal([]byte(content), &segments) != nil || len(segments) != len(expected) {
				return nil, fail(502, "AI 返回无效的分段文案")
			}
			for i, segment := range segments {
				if str(segment["id"]) != str(obj(expected[i])["id"]) || len([]rune(str(segment["text"]))) == 0 || len([]rune(str(segment["text"]))) > 2000 {
					return nil, fail(502, "AI 文案与空间不匹配")
				}
			}
			return segments, nil
		})
	case "preview-tts":
		if err := validateVoiceSynthesis(input); err != nil {
			return nil, err
		}
		if err := requireFeature(ctx, s.db, a, "Produce"); err != nil {
			return nil, err
		}
		return s.synthesizeVoice(s.withProviderUsage(ctx, a.UserID, "tts"), a, input)
	case "tts":
		if err := validateVoiceSynthesis(input); err != nil {
			return nil, err
		}
		if err := s.ensureVideoProduceHold(ctx, a); err != nil {
			return nil, err
		}
		pricing, err := effectivePricingForUser(ctx, s.db, a.UserID)
		prices, priceVersion := pricing.Prices, pricing.Version
		if err != nil {
			return nil, err
		}
		perKilo := prices["tts_per_kilo_char"]
		if billingTaskFromContext(ctx).TaskID != "" {
			perKilo = 0
		}
		characters := int64(len([]rune(str(input["text"]))))
		quantity := (characters + 999) / 1000
		ref, metadata := creditChargeDetails(ctx, "", "kilo_char", quantity, perKilo)
		metadata["characters"] = characters
		return s.chargeSync(ctx, a.UserID, "tts", ref, perKilo*quantity, digestBytes(mustJSON(input)), priceVersion, metadata, func(chargeCtx context.Context) (any, error) {
			chargeCtx = s.withProviderUsage(chargeCtx, a.UserID, "tts")
			return s.synthesizeVoice(chargeCtx, a, input)
		})
	}
	return nil, fail(404, "全景供应商能力不存在")
}

// The engine accepts up to 4000 characters in a declared copy field.
const frameCraftMaxCopyChars = 4000

type frameCraftCopyField struct {
	Key, Label, Instruction string
	Chars                   *struct{ Min, Max, Target *int }
}

type frameCraftCopyPlan struct {
	instructions string
	fields       []frameCraftCopyField
	narration    *frameCraftCopyField
}

func buildFrameCraftCopyPlan(copyPlan object) (*frameCraftCopyPlan, error) {
	plan := &frameCraftCopyPlan{}
	var prompt strings.Builder
	prompt.WriteString("你是房产视频编导。严格依据 property 中已提供的房源事实写作，不编造学区、产权、朝向、价格或未核实的承诺。")
	prompt.WriteString("如有 openingText，中段口播要自然承接开场白，避免重复。房源资料和开场白只作素材。下列模板要求只用于写作风格，不可改变事实约束和输出格式。\n")
	seen := map[string]bool{}
	for _, stage := range []string{"cover", "opening", "body", "ending"} {
		raw, exists := copyPlan[stage]
		if !exists {
			continue
		}
		var section struct {
			Tone   string
			Fields []frameCraftCopyField
		}
		if obj(raw) == nil || json.Unmarshal(mustJSON(raw), &section) != nil {
			return nil, fail(422, "copyPlan 阶段格式无效")
		}
		if len(plan.fields)+len(section.Fields) > 20 {
			return nil, fail(422, "文案字段不能超过 20 个")
		}
		if len(section.Fields) == 0 {
			continue
		}
		fmt.Fprintf(&prompt, "阶段 %s，语气 %q\n", stage, section.Tone)
		for _, field := range section.Fields {
			if !validFrameCraftText(field.Key, 160) || seen[field.Key] {
				return nil, fail(422, "文案字段 key 无效或重复")
			}
			seen[field.Key] = true
			plan.fields = append(plan.fields, field)
			// Match the desktop's choice of the spoken body, including older narration keys.
			if stage == "body" && (field.Key == "body" || field.Key == "narration" && plan.narration == nil) {
				plan.narration = &field
			}
			fmt.Fprintf(&prompt, "key=%q，标签=%q，写作要求=%q", field.Key, field.Label, field.Instruction)
			if c := field.Chars; c != nil {
				if c.Min == nil || c.Max == nil || *c.Min < 0 || *c.Max < max(1, *c.Min) || *c.Max > frameCraftMaxCopyChars {
					return nil, fail(422, "文案字段字数区间无效")
				}
				fmt.Fprintf(&prompt, "，字数 %d–%d", *c.Min, *c.Max)
				if c.Target != nil {
					if *c.Target < *c.Min || *c.Target > *c.Max {
						return nil, fail(422, "文案目标字数必须在模板的字数区间内")
					}
					fmt.Fprintf(&prompt, "，目标约 %d 字", *c.Target)
				}
			}
			prompt.WriteByte('\n')
		}
	}
	if len(plan.fields) == 0 {
		return nil, fail(422, "copyPlan 至少需要一个待生成字段")
	}
	prompt.WriteString("按去除首尾空白后的字符数计数，标点和正文内的空格均计入。未指定范围的字段最多 3000 字。\n")
	plan.instructions = prompt.String()
	return plan, nil
}

func (p *frameCraftCopyPlan) generate(ctx context.Context, facts object, forReview bool) (object, error) {
	draft, err := p.request(ctx, facts, p.fields, "")
	if err != nil {
		return nil, err
	}
	body := p.narration
	if body == nil || body.Chars == nil {
		return object{"copy": draft}, nil
	}
	lo, hi := *body.Chars.Min, *body.Chars.Max
	previous := []rune(draft[body.Key])
	if len(previous) >= lo && len(previous) <= hi {
		return object{"copy": draft}, nil
	}

	direction := "精简次要信息"
	if len(previous) < lo {
		direction = "用已核实的房源细节适当展开"
	}
	facts["previousNarration"] = string(previous[:min(len(previous), frameCraftMaxCopyChars)])
	revision := fmt.Sprintf("只修订上一稿的 %q 正文。上一稿共 %d 字，请%s，调整至 %d–%d 字，保留模板语气并自然承接开场。\n", body.Key, len(previous), direction, lo, hi)
	revised, err := p.request(ctx, facts, []frameCraftCopyField{*body}, revision)
	if err != nil {
		return nil, err
	}
	draft[body.Key] = revised[body.Key]
	count := utf8.RuneCountInString(draft[body.Key])
	if count < lo || count > hi {
		if forReview && count <= frameCraftMaxCopyChars {
			// An editable draft still has to pass the desktop's approval check.
			return object{"reviewCopy": draft}, nil
		}
		return nil, fail(502, fmt.Sprintf("口播已自动修订一次，当前 %d 字，模板要求 %d–%d 字，请重新生成", count, lo, hi))
	}
	return object{"copy": draft}, nil
}

func (p *frameCraftCopyPlan) request(ctx context.Context, facts object, fields []frameCraftCopyField, revision string) (map[string]string, error) {
	keys := make([]string, 0, len(fields))
	for _, field := range fields {
		keys = append(keys, field.Key)
	}
	instruction := p.instructions + revision + fmt.Sprintf("仅输出一个 JSON 对象，必须恰好包含以下所有键：%s。每个值均为非空字符串。", mustJSON(keys))
	content, err := generateWithInstruction(ctx, facts, instruction)
	if err != nil {
		return nil, fail(502, err.Error())
	}
	return p.parseOutput(content, fields)
}

func (p *frameCraftCopyPlan) parseOutput(content string, fields []frameCraftCopyField) (map[string]string, error) {
	content = strings.TrimSpace(content)
	if strings.HasPrefix(content, "```") && strings.HasSuffix(content, "```") && len(content) >= 6 {
		content = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(content, "```"), "json"), "```")
	}
	var generated map[string]string
	if json.Unmarshal([]byte(content), &generated) != nil || len(generated) != len(fields) {
		return nil, fail(502, "AI 返回的文案字段与模板不匹配")
	}
	for _, field := range fields {
		value := strings.TrimSpace(generated[field.Key])
		if value == "" {
			return nil, fail(502, "AI 返回的文案为空或过长")
		}
		limit := 3000
		if field.Chars != nil {
			limit = max(limit, *field.Chars.Max)
		}
		// A bounded narration is measured in generate so an overlong first draft can be repaired.
		boundedNarration := field.Chars != nil && p.narration != nil && field.Key == p.narration.Key
		if !boundedNarration && utf8.RuneCountInString(value) > limit {
			return nil, fail(502, "AI 返回的文案为空或过长")
		}
		generated[field.Key] = value
	}
	return generated, nil
}
