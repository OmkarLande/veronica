package pipeline

import (
	"strings"
	"testing"
)

func TestPresetFor(t *testing.T) {
	cases := map[string]struct {
		preset string
		port   int
		out    string
	}{
		"nextjs":           {"nextjs", 3000, ""},
		"vite":             {"static", 80, "dist"},
		"create-react-app": {"static", 80, "build"},
		"remix":            {"node", 3000, ""},
		"":                 {"static", 80, "."},
		"something-new":    {"", 0, ""},
	}
	for fw, want := range cases {
		p, port, out, _ := PresetFor(fw)
		if p != want.preset || port != want.port || out != want.out {
			t.Errorf("%q: got %s/%d/%s, want %+v", fw, p, port, out, want)
		}
	}
}

func TestPresetDockerfile(t *testing.T) {
	args := PublicBuildArgs(map[string]string{"NEXT_PUBLIC_API": "https://api", "DB_PASSWORD": "secret", "VITE_X": "1"})
	if strings.Join(args, ",") != "NEXT_PUBLIC_API=https://api,VITE_X=1" {
		t.Fatalf("public args = %v (secrets must not become build args)", args)
	}
	df, err := PresetDockerfile("nextjs", "", "", args)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"ARG NEXT_PUBLIC_API\n", "ARG VITE_X\n", "RUN npm run build\n", `CMD ["npx", "next", "start"`} {
		if !strings.Contains(df, want) {
			t.Errorf("nextjs Dockerfile missing %q", want)
		}
	}
	if strings.Contains(df, "https://api") || strings.Contains(df, "secret") {
		t.Error("values must not be written into the Dockerfile")
	}
	st, err := PresetDockerfile("static", "pnpm build", "build", nil)
	if err != nil || !strings.Contains(st, "COPY --from=build /app/build /srv") || !strings.Contains(st, "pnpm build") || !strings.Contains(st, "try_files") {
		t.Fatalf("static Dockerfile: %v\n%s", err, st)
	}
	for _, bad := range [][3]string{
		{"rails", "", ""},
		{"static", "npm run build\nRUN curl evil", ""},
		{"static", "", "../../etc"},
		{"static", "", "/srv"},
	} {
		if _, err := PresetDockerfile(bad[0], bad[1], bad[2], nil); err == nil {
			t.Errorf("expected an error for %q", bad)
		}
	}
}
