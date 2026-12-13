package server

import "testing"

func TestDBFromInspect(t *testing.T) {
	pg := `["PATH=/usr/bin","POSTGRES_USER=doona","POSTGRES_PASSWORD=s3cret","POSTGRES_DB=doona"]` + "\n" +
		`{"bridge":{},"myapp_default":{},"aaa_proxy":{}}`
	in, err := dbFromInspect(pg)
	if err != nil {
		t.Fatal(err)
	}
	if in.Kind != "postgres" || in.Port != 5432 || in.User != "doona" || in.Database != "doona" || in.SSLMode != "prefer" {
		t.Fatalf("postgres fields: %+v", in)
	}
	if in.Password == nil || *in.Password != "s3cret" {
		t.Fatal("password not read")
	}
	if in.Network != "aaa_proxy" { // first user network, sorted; bridge skipped
		t.Fatalf("network = %q", in.Network)
	}

	in, err = dbFromInspect(`["POSTGRES_PASSWORD=x"]` + "\n" + `{"bridge":{}}`)
	if err != nil || in.User != "postgres" || in.Database != "postgres" || in.Network != "" {
		t.Fatalf("postgres defaults: %+v err=%v", in, err)
	}

	in, err = dbFromInspect(`["MYSQL_USER=app","MYSQL_PASSWORD=p","MYSQL_DATABASE=shop"]` + "\n" + `{"net1":{}}`)
	if err != nil || in.Kind != "mysql" || in.User != "app" || in.Database != "shop" || in.Network != "net1" {
		t.Fatalf("mysql: %+v err=%v", in, err)
	}

	if _, err := dbFromInspect(`["POSTGRES_PASSWORD_FILE=/run/secrets/pw"]` + "\n" + `{}`); err == nil {
		t.Fatal("expected an error when no password is in the environment")
	}
	if _, err := dbFromInspect("garbage"); err == nil {
		t.Fatal("expected an error on bad output")
	}
}
