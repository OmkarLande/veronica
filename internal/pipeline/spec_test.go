package pipeline

import (
	"reflect"
	"testing"
)

func TestCIOnlySpec(t *testing.T) {
	yml := "secrets: [NPM_TOKEN]\ntest: { image: node:22, command: npm test }\nstages:\n" +
		"  - name: Build package\n    image: node:22\n    run: npm run build\n" +
		"  - test\n" +
		"  - name: Publish\n    image: node:22\n    run: npm publish\n"
	sp, err := ParseSpec("veronica.yml", []byte(yml))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Checkout", "Build package", "Test", "Publish"}
	if got := PlanNames(buildPlan(sp, true, false, false)); !reflect.DeepEqual(got, want) {
		t.Fatalf("plan = %v, want %v", got, want)
	}
}

func TestDeploySpecPlanUnchanged(t *testing.T) {
	sp, err := ParseSpec("veronica.yml", []byte("stages:\n  - test\n  - deploy\n"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Checkout", "Test", "Build", "Deploy", "Health"}
	if got := PlanNames(buildPlan(sp, true, false, false)); !reflect.DeepEqual(got, want) {
		t.Fatalf("plan = %v, want %v", got, want)
	}
}

func TestStageRules(t *testing.T) {
	ok := []string{
		"stages:\n  - build\n", // image build only, no deploy
		"stages:\n  - build\n  - name: M\n    on: app\n    run: x\n", // app step after build, no deploy
	}
	for _, y := range ok {
		if _, err := ParseSpec("veronica.yml", []byte(y)); err != nil {
			t.Errorf("%q: %v", y, err)
		}
	}
	bad := []string{
		"stages:\n  - name: M\n    on: app\n    run: x\n",             // app step with no image at all
		"stages:\n  - deploy\n  - build\n",                            // build after deploy
		"stages:\n  - name: M\n    on: app\n    run: x\n  - deploy\n", // app step before the implied build
	}
	for _, y := range bad {
		if _, err := ParseSpec("veronica.yml", []byte(y)); err == nil {
			t.Errorf("%q: want an error", y)
		}
	}
}
