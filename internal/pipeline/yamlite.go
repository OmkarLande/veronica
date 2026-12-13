package pipeline

// yamlite parses the YAML subset used by veronica.yml: block mappings and
// sequences (indentation based), plain/quoted scalars, literal (|) and folded
// (>) block strings, comments, and simple flow collections ([a, b], {k: v}).
// No anchors, tags or multi-document streams. Scalars stay strings; callers
// convert. Errors carry line numbers.

import (
	"fmt"
	"strings"
)

type yline struct {
	n      int    // 1-based line number
	indent int    // leading spaces
	text   string // content without indent and trailing comment
	raw    string // original line (for block scalars)
}

type yamlErr struct {
	line int
	msg  string
}

func (e *yamlErr) Error() string { return fmt.Sprintf("veronica.yml line %d: %s", e.line, e.msg) }

// ParseYAML returns map[string]any / []any / string values.
func ParseYAML(src string) (any, error) {
	var lines []yline
	for i, raw := range strings.Split(strings.ReplaceAll(src, "\r\n", "\n"), "\n") {
		if strings.Contains(raw, "\t") && strings.TrimLeft(raw, " ") != strings.TrimLeft(raw, " \t") {
			return nil, &yamlErr{i + 1, "tabs are not allowed for indentation"}
		}
		trimmed := strings.TrimLeft(raw, " ")
		content := strings.TrimRight(stripComment(trimmed), " ")
		lines = append(lines, yline{n: i + 1, indent: len(raw) - len(trimmed), text: content, raw: raw})
	}
	p := &yparser{lines: lines}
	p.skipBlank()
	if p.i >= len(p.lines) {
		return map[string]any{}, nil
	}
	if strings.HasPrefix(p.lines[p.i].text, "---") {
		p.i++
		p.skipBlank()
	}
	v, err := p.block(p.lines[p.i].indent)
	if err != nil {
		return nil, err
	}
	p.skipBlank()
	if p.i < len(p.lines) {
		return nil, &yamlErr{p.lines[p.i].n, "unexpected indentation"}
	}
	return v, nil
}

type yparser struct {
	lines []yline
	i     int
}

func (p *yparser) skipBlank() {
	for p.i < len(p.lines) && p.lines[p.i].text == "" {
		p.i++
	}
}

// block parses a mapping or sequence whose items sit at exactly indent.
func (p *yparser) block(indent int) (any, error) {
	p.skipBlank()
	if p.i >= len(p.lines) {
		return nil, nil
	}
	if isSeqItem(p.lines[p.i].text) {
		return p.seq(indent)
	}
	return p.mapping(indent)
}

func isSeqItem(t string) bool { return t == "-" || strings.HasPrefix(t, "- ") }

func (p *yparser) seq(indent int) ([]any, error) {
	out := []any{}
	for {
		p.skipBlank()
		if p.i >= len(p.lines) {
			return out, nil
		}
		l := p.lines[p.i]
		if l.indent < indent {
			return out, nil
		}
		if l.indent > indent {
			return nil, &yamlErr{l.n, "unexpected indentation in list"}
		}
		if !isSeqItem(l.text) {
			return out, nil
		}
		rest := strings.TrimSpace(strings.TrimPrefix(l.text, "-"))
		p.i++
		switch {
		case rest == "":
			v, err := p.childBlock(indent)
			if err != nil {
				return nil, err
			}
			out = append(out, v)
		case isMapStart(rest):
			// "- key: value" starts a mapping whose other keys are indented
			// to the column after "- ".
			col := l.indent + strings.Index(l.text, rest)
			m := map[string]any{}
			if err := p.mapEntry(rest, l, col, m); err != nil {
				return nil, err
			}
			p.skipBlank()
			if p.i < len(p.lines) && p.lines[p.i].indent == col && !isSeqItem(p.lines[p.i].text) {
				more, err := p.mapping(col)
				if err != nil {
					return nil, err
				}
				for k, v := range more {
					if _, dup := m[k]; dup {
						return nil, &yamlErr{l.n, "duplicate key " + k}
					}
					m[k] = v
				}
			}
			out = append(out, m)
		default:
			v, err := p.scalarOrFlow(rest, l, indent)
			if err != nil {
				return nil, err
			}
			out = append(out, v)
		}
	}
}

func isMapStart(t string) bool {
	if strings.HasPrefix(t, "\"") || strings.HasPrefix(t, "'") || strings.HasPrefix(t, "[") || strings.HasPrefix(t, "{") {
		return false
	}
	k, _, ok := cutKey(t)
	return ok && k != ""
}

// cutKey splits "key: value" / "key:" (colon must be followed by space or EOL).
func cutKey(t string) (string, string, bool) {
	for i := 0; i < len(t); i++ {
		if t[i] == ':' && (i == len(t)-1 || t[i+1] == ' ') {
			return strings.TrimSpace(t[:i]), strings.TrimSpace(t[i+1:]), true
		}
	}
	return "", "", false
}

func (p *yparser) mapping(indent int) (map[string]any, error) {
	out := map[string]any{}
	for {
		p.skipBlank()
		if p.i >= len(p.lines) {
			return out, nil
		}
		l := p.lines[p.i]
		if l.indent < indent {
			return out, nil
		}
		if l.indent > indent {
			return nil, &yamlErr{l.n, "unexpected indentation"}
		}
		if isSeqItem(l.text) {
			return out, nil
		}
		if !isMapStart(l.text) {
			return nil, &yamlErr{l.n, "expected \"key: value\""}
		}
		p.i++
		if err := p.mapEntry(l.text, l, indent, out); err != nil {
			return nil, err
		}
	}
}

func (p *yparser) mapEntry(t string, l yline, indent int, out map[string]any) error {
	k, v, _ := cutKey(t)
	k = unquote(k)
	if _, dup := out[k]; dup {
		return &yamlErr{l.n, "duplicate key " + k}
	}
	if v == "" {
		child, err := p.childBlock(indent)
		if err != nil {
			return err
		}
		out[k] = child
		return nil
	}
	val, err := p.scalarOrFlow(v, l, indent)
	if err != nil {
		return err
	}
	out[k] = val
	return nil
}

// childBlock parses a nested block (more indented than parent), or nil.
// A sequence may also sit at the parent's indent under a key ("key:\n- a").
func (p *yparser) childBlock(parent int) (any, error) {
	p.skipBlank()
	if p.i >= len(p.lines) {
		return nil, nil
	}
	l := p.lines[p.i]
	if l.indent > parent || (l.indent == parent && isSeqItem(l.text)) {
		return p.block(l.indent)
	}
	return nil, nil
}

func (p *yparser) scalarOrFlow(v string, l yline, indent int) (any, error) {
	switch {
	case v == "|" || v == "|-" || v == ">" || v == ">-":
		return p.blockScalar(v, indent), nil
	case strings.HasPrefix(v, "["):
		return parseFlowSeq(v, l.n)
	case strings.HasPrefix(v, "{"):
		return parseFlowMap(v, l.n)
	}
	if (strings.HasPrefix(v, "\"") && !strings.HasSuffix(v, "\"")) || (strings.HasPrefix(v, "'") && !strings.HasSuffix(v, "'")) || v == "\"" || v == "'" {
		return nil, &yamlErr{l.n, "unterminated quoted string"}
	}
	return unquote(v), nil
}

func (p *yparser) blockScalar(kind string, indent int) string {
	var parts []string
	blockIndent := -1
	for p.i < len(p.lines) {
		l := p.lines[p.i]
		rawTrim := strings.TrimLeft(l.raw, " ")
		rawIndent := len(l.raw) - len(rawTrim)
		if rawTrim == "" {
			parts = append(parts, "")
			p.i++
			continue
		}
		if rawIndent <= indent {
			break
		}
		if blockIndent < 0 {
			blockIndent = rawIndent
		}
		if rawIndent < blockIndent {
			break
		}
		parts = append(parts, l.raw[blockIndent:])
		p.i++
	}
	for len(parts) > 0 && parts[len(parts)-1] == "" {
		parts = parts[:len(parts)-1]
	}
	var s string
	if strings.HasPrefix(kind, ">") {
		s = strings.Join(parts, " ")
	} else {
		s = strings.Join(parts, "\n")
	}
	if !strings.HasSuffix(kind, "-") && s != "" {
		s += "\n"
	}
	return s
}

func stripComment(t string) string {
	inS, inD := false, false
	for i := 0; i < len(t); i++ {
		switch t[i] {
		case '\'':
			if !inD {
				inS = !inS
			}
		case '"':
			if !inS && (i == 0 || t[i-1] != '\\') {
				inD = !inD
			}
		case '#':
			if !inS && !inD && (i == 0 || t[i-1] == ' ') {
				return t[:i]
			}
		}
	}
	return t
}

func unquote(s string) string {
	if len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'' {
		return strings.ReplaceAll(s[1:len(s)-1], "''", "'")
	}
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		r := strings.NewReplacer(`\"`, `"`, `\\`, `\`, `\n`, "\n", `\t`, "\t")
		return r.Replace(s[1 : len(s)-1])
	}
	return s
}

func splitFlow(inner string) []string {
	var parts []string
	depth, start := 0, 0
	inS, inD := false, false
	for i := 0; i < len(inner); i++ {
		c := inner[i]
		switch {
		case c == '\'' && !inD:
			inS = !inS
		case c == '"' && !inS:
			inD = !inD
		case inS || inD:
		case c == '[' || c == '{':
			depth++
		case c == ']' || c == '}':
			depth--
		case c == ',' && depth == 0:
			parts = append(parts, strings.TrimSpace(inner[start:i]))
			start = i + 1
		}
	}
	if last := strings.TrimSpace(inner[start:]); last != "" {
		parts = append(parts, last)
	}
	return parts
}

func parseFlowSeq(v string, n int) (any, error) {
	if !strings.HasSuffix(v, "]") {
		return nil, &yamlErr{n, "unterminated [ list"}
	}
	out := []any{}
	for _, part := range splitFlow(v[1 : len(v)-1]) {
		if strings.HasPrefix(part, "[") {
			x, err := parseFlowSeq(part, n)
			if err != nil {
				return nil, err
			}
			out = append(out, x)
		} else if strings.HasPrefix(part, "{") {
			x, err := parseFlowMap(part, n)
			if err != nil {
				return nil, err
			}
			out = append(out, x)
		} else {
			out = append(out, unquote(part))
		}
	}
	return out, nil
}

func parseFlowMap(v string, n int) (any, error) {
	if !strings.HasSuffix(v, "}") {
		return nil, &yamlErr{n, "unterminated { map"}
	}
	out := map[string]any{}
	for _, part := range splitFlow(v[1 : len(v)-1]) {
		k, val, ok := cutKey(part)
		if !ok {
			return nil, &yamlErr{n, "expected key: value inside { }"}
		}
		if strings.HasPrefix(val, "[") {
			x, err := parseFlowSeq(val, n)
			if err != nil {
				return nil, err
			}
			out[unquote(k)] = x
			continue
		}
		out[unquote(k)] = unquote(val)
	}
	return out, nil
}
