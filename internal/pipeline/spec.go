package pipeline

// Pipeline as code: veronica.yml / veronica.yaml / veronica.json at the repo root.
//
//	env: { KEY: value }            # extra env for custom stages (and app/compose runs)
//	secrets: [NPM_TOKEN]            # project env vars passed to on: veronica and test stages, masked in logs
//	dockerfile: Dockerfile          # image mode
//	context: .
//	port: 8080
//	test: { image: golang:1.24, command: go test ./... }   # the built-in "test" stage
//	stages:
//	  - name: Lint                  # custom stage
//	    image: node:22              # on: veronica (default) → throwaway container, repo at /src
//	    run: npm run lint
//	    timeout: 5m
//	  - test                        # built-in (uses test: above or project settings)
//	  - build                       # built-in
//	  - name: Migrate
//	    on: app                     # one-off container of the new image (compose: service: api)
//	    run: npm run migrate
//	  - deploy                      # built-in: Deploy + Health (adds Build if not listed).
//	                                # Leave deploy out for a CI-only run: just Checkout and the listed stages.
//	  - name: Smoke
//	    on: server                  # host shell in the app dir (compose mode, opt-in per project)
//	    run: curl -fsS localhost:8080/health

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type StageSpec struct {
	Name    string `json:"name"`
	Image   string `json:"image"`
	Run     string `json:"run"`
	On      string `json:"on"` // veronica | app | server
	Service string `json:"service"`
	Timeout string `json:"timeout"`
	Builtin string `json:"-"` // test | build | deploy
	timeout time.Duration
}

type Spec struct {
	Env map[string]string `json:"env"`
	// Secrets names project env vars (stored encrypted) that on: veronica and test
	// stages receive. Opt-in per name, so a repo can't read secrets it doesn't list.
	Secrets    []string `json:"secrets"`
	Dockerfile string   `json:"dockerfile"`
	Context    string   `json:"context"`
	Port       int      `json:"port"`
	Test       struct {
		Image   string `json:"image"`
		Command string `json:"command"`
	} `json:"test"`
	Stages []StageSpec `json:"-"`
	File   string      `json:"-"`
}

var (
	stageNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$`)
	envKeyRe    = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

const (
	DefaultStepImage = "alpine:3.20"
	maxStageTimeout  = time.Hour
	defStageTimeout  = 20 * time.Minute
)

// SpecFiles are looked up in this order.
var SpecFiles = []string{"veronica.yml", "veronica.yaml", "veronica.json"}

// ParseSpec reads a pipeline file's contents.
func ParseSpec(name string, data []byte) (*Spec, error) {
	var raw any
	if strings.HasSuffix(name, ".json") {
		if err := json.Unmarshal(data, &raw); err != nil {
			return nil, fmt.Errorf("%s: %v", name, err)
		}
	} else {
		v, err := ParseYAML(string(data))
		if err != nil {
			return nil, err
		}
		raw = v
	}
	root, ok := raw.(map[string]any)
	if !ok {
		if raw == nil {
			return &Spec{File: name}, nil
		}
		return nil, fmt.Errorf("%s: top level must be a mapping", name)
	}
	sp := &Spec{File: name, Env: map[string]string{}}
	known := map[string]bool{"env": true, "secrets": true, "dockerfile": true, "context": true, "port": true, "test": true, "stages": true}
	for k := range root {
		if !known[k] {
			return nil, fmt.Errorf("%s: unknown key %q (allowed: env, secrets, dockerfile, context, port, test, stages)", name, k)
		}
	}
	if list, ok := root["secrets"].([]any); ok {
		for _, v := range list {
			s, _ := v.(string)
			if !envKeyRe.MatchString(s) {
				return nil, fmt.Errorf("%s: invalid secret name %q", name, fmt.Sprint(v))
			}
			sp.Secrets = append(sp.Secrets, s)
		}
	} else if root["secrets"] != nil {
		return nil, fmt.Errorf("%s: secrets must be a list of env var names", name)
	}
	sp.Dockerfile, _ = root["dockerfile"].(string)
	sp.Context, _ = root["context"].(string)
	switch p := root["port"].(type) {
	case string:
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 {
			return nil, fmt.Errorf("%s: port must be a number", name)
		}
		sp.Port = n
	case float64:
		sp.Port = int(p)
	}
	if m, ok := root["env"].(map[string]any); ok {
		for k, v := range m {
			if !envKeyRe.MatchString(k) {
				return nil, fmt.Errorf("%s: invalid env name %q", name, k)
			}
			s := fmt.Sprint(v)
			if strings.ContainsAny(s, "\n\r") {
				return nil, fmt.Errorf("%s: env %s may not contain newlines", name, k)
			}
			sp.Env[k] = s
		}
	}
	if m, ok := root["test"].(map[string]any); ok {
		sp.Test.Image, _ = m["image"].(string)
		sp.Test.Command, _ = m["command"].(string)
	}
	if list, ok := root["stages"].([]any); ok {
		for i, item := range list {
			st, err := parseStage(item)
			if err != nil {
				return nil, fmt.Errorf("%s: stage %d: %v", name, i+1, err)
			}
			sp.Stages = append(sp.Stages, st)
		}
		if err := validateStages(sp.Stages); err != nil {
			return nil, fmt.Errorf("%s: %v", name, err)
		}
	} else if root["stages"] != nil {
		return nil, fmt.Errorf("%s: stages must be a list", name)
	}
	return sp, nil
}

func parseStage(item any) (StageSpec, error) {
	switch v := item.(type) {
	case string:
		switch v {
		case "test", "build", "deploy":
			return StageSpec{Name: strings.ToUpper(v[:1]) + v[1:], Builtin: v}, nil
		}
		return StageSpec{}, fmt.Errorf("%q is not a built-in stage (test, build, deploy); custom stages need name and run", v)
	case map[string]any:
		st := StageSpec{}
		for k, val := range v {
			s, _ := val.(string)
			switch k {
			case "name":
				st.Name = s
			case "image":
				st.Image = s
			case "run":
				st.Run = s
			case "on":
				st.On = s
			case "service":
				st.Service = s
			case "timeout":
				st.Timeout = s
			default:
				return st, fmt.Errorf("unknown key %q (name, image, run, on, service, timeout)", k)
			}
		}
		if !stageNameRe.MatchString(st.Name) {
			return st, errors.New("name is required (letters, digits, spaces, . _ -; max 40)")
		}
		switch strings.ToLower(st.Name) {
		case "checkout", "test", "build", "deploy", "health", "restore":
			return st, fmt.Errorf("%q is a built-in stage name; use the bare keyword (e.g. - build) or pick another name", st.Name)
		}
		if strings.TrimSpace(st.Run) == "" {
			return st, fmt.Errorf("%s: run is required", st.Name)
		}
		switch st.On {
		case "":
			st.On = "veronica"
		case "veronica", "app", "server":
		default:
			return st, fmt.Errorf("%s: on must be veronica, app or server", st.Name)
		}
		if st.Image != "" && st.On != "veronica" {
			return st, fmt.Errorf("%s: image only applies to on: veronica", st.Name)
		}
		if st.Image == "" && st.On == "veronica" {
			st.Image = DefaultStepImage
		}
		st.timeout = defStageTimeout
		if st.Timeout != "" {
			d, err := time.ParseDuration(st.Timeout)
			if err != nil || d <= 0 || d > maxStageTimeout {
				return st, fmt.Errorf("%s: timeout must be like 90s, 5m or 1h (max 1h)", st.Name)
			}
			st.timeout = d
		}
		return st, nil
	}
	return StageSpec{}, errors.New("must be a built-in name or a mapping")
}

func validateStages(stages []StageSpec) error {
	seen := map[string]bool{}
	count := map[string]int{}
	buildAt, deployAt := -1, -1
	for i, st := range stages {
		key := strings.ToLower(st.Name)
		if seen[key] {
			return fmt.Errorf("duplicate stage name %q", st.Name)
		}
		seen[key] = true
		if st.Builtin != "" {
			count[st.Builtin]++
			if count[st.Builtin] > 1 {
				return fmt.Errorf("built-in %q listed twice", st.Builtin)
			}
			if st.Builtin == "build" {
				buildAt = i
			}
			if st.Builtin == "deploy" {
				deployAt = i
			}
		}
	}
	// Without deploy the run is CI only (e.g. a library that tests and publishes itself).
	if deployAt >= 0 && buildAt > deployAt {
		return errors.New("build must come before deploy")
	}
	for i, st := range stages {
		if st.On == "app" && i < buildAt && buildAt >= 0 {
			return fmt.Errorf("%s: on: app needs the new image, so it must come after build", st.Name)
		}
		if st.On == "app" && buildAt < 0 && (deployAt < 0 || i < deployAt) {
			return fmt.Errorf("%s: on: app needs the new image; add a build stage before it", st.Name)
		}
	}
	return nil
}

// ---------------------------------------------------------------- plan

// Plan stage kinds.
const (
	KCheckout = "checkout"
	KTest     = "test"
	KCustom   = "custom"
	KBuild    = "build"
	KDeploy   = "deploy"
	KHealth   = "health"
)

type planStage struct {
	Name string
	Kind string
	Spec *StageSpec
}

// buildPlan expands a spec (or the defaults) into concrete stages.
func buildPlan(sp *Spec, hasTest, rollback, compose bool) []planStage {
	if rollback {
		if compose {
			return []planStage{{"Checkout", KCheckout, nil}, {"Build", KBuild, nil}, {"Deploy", KDeploy, nil}, {"Health", KHealth, nil}}
		}
		return []planStage{{"Deploy", KDeploy, nil}, {"Health", KHealth, nil}}
	}
	plan := []planStage{{"Checkout", KCheckout, nil}}
	if sp == nil || len(sp.Stages) == 0 {
		if hasTest {
			plan = append(plan, planStage{"Test", KTest, nil})
		}
		return append(plan, planStage{"Build", KBuild, nil}, planStage{"Deploy", KDeploy, nil}, planStage{"Health", KHealth, nil})
	}
	built := false
	for i := range sp.Stages {
		st := &sp.Stages[i]
		switch st.Builtin {
		case "test":
			plan = append(plan, planStage{st.Name, KTest, st})
		case "build":
			plan = append(plan, planStage{"Build", KBuild, st})
			built = true
		case "deploy":
			if !built {
				plan = append(plan, planStage{"Build", KBuild, nil})
				built = true
			}
			plan = append(plan, planStage{"Deploy", KDeploy, st}, planStage{"Health", KHealth, nil})
		default:
			plan = append(plan, planStage{st.Name, KCustom, st})
		}
	}
	return plan
}

// PlanNames is used by the API to show a pipeline before it runs.
func PlanNames(plan []planStage) []string {
	out := make([]string, len(plan))
	for i, p := range plan {
		out[i] = p.Name
	}
	return out
}
