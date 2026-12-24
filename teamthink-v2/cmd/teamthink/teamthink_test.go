package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// fakeRouter records provider changes the way NeoRouter answers them.
type fakeRouter struct {
	definitions []string
	accounts    []map[string]any
	expired     bool
	logins      int
	syncs       int
}

func (f *fakeRouter) serve(t *testing.T) *router {
	t.Helper()
	mux := http.NewServeMux()
	reply := func(w http.ResponseWriter, v any) { _ = json.NewEncoder(w).Encode(v) }
	mux.HandleFunc("POST /api/v1/auth/login", func(w http.ResponseWriter, r *http.Request) {
		f.logins++
		f.expired = false
		reply(w, map[string]any{"session": map[string]string{"token": "t"}})
	})
	mux.HandleFunc("GET /api/v1/providers/definitions", func(w http.ResponseWriter, r *http.Request) {
		list := []map[string]string{}
		for _, id := range f.definitions {
			list = append(list, map[string]string{"id": id})
		}
		reply(w, map[string]any{"definitions": list})
	})
	mux.HandleFunc("GET /api/v1/providers/accounts", func(w http.ResponseWriter, r *http.Request) {
		reply(w, map[string]any{"accounts": f.accounts})
	})
	mux.HandleFunc("POST /api/v1/providers/accounts", func(w http.ResponseWriter, r *http.Request) {
		in := map[string]any{}
		_ = json.NewDecoder(r.Body).Decode(&in)
		in["id"] = "a1"
		f.accounts = append(f.accounts, in)
		reply(w, map[string]any{"account": in})
	})
	mux.HandleFunc("PATCH /api/v1/providers/accounts/{id}", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&f.accounts[0])
		reply(w, map[string]any{})
	})
	mux.HandleFunc("POST /api/v1/providers/accounts/{id}/sync", func(w http.ResponseWriter, r *http.Request) {
		if f.expired {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		f.syncs++
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return newRouter(srv.URL)
}

func TestPoolIsAddedOnceAndUpdated(t *testing.T) {
	f := &fakeRouter{definitions: []string{"custom_openai", "teamthink"}}
	r := f.serve(t)
	ctx := context.Background()
	for _, key := range []string{"old", "new"} {
		id, err := r.putAccount(ctx, "Office", "http://192.168.1.5:7722/v1", key)
		if err != nil || id != "a1" {
			t.Fatalf("id %q, err %v", id, err)
		}
	}
	if len(f.accounts) != 1 {
		t.Fatalf("got %d providers, want 1", len(f.accounts))
	}
	a := f.accounts[0]
	if a["definitionId"] != "teamthink" || a["secret"] != "new" || a["concurrent"] != float64(1) {
		t.Fatalf("provider is %v", a)
	}
}

func TestStandardNeoRouterGetsACustomProvider(t *testing.T) {
	f := &fakeRouter{definitions: []string{"custom_openai"}}
	if _, err := f.serve(t).putAccount(context.Background(), "Office", "http://192.168.1.5:7722/v1", "k"); err != nil {
		t.Fatal(err)
	}
	if f.accounts[0]["definitionId"] != "custom_openai" {
		t.Fatalf("provider is %v", f.accounts[0])
	}
}

func TestSyncsOnlyWhenModelsChangeAndSignsInAgain(t *testing.T) {
	models := `{"data":[]}`
	pool := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(models)) }))
	defer pool.Close()
	f := &fakeRouter{}
	l := &link{engine: &engine{api: &client{base: pool.URL}}, router: f.serve(t), accountID: "a1"}
	step := func(want int) {
		t.Helper()
		if err := l.refresh(context.Background()); err != nil {
			t.Fatal(err)
		}
		if f.syncs != want {
			t.Fatalf("synced %d times, want %d", f.syncs, want)
		}
	}
	step(1)
	step(1)
	models, f.expired = `{"data":[{"id":"m"}]}`, true
	step(2)
	if f.logins != 1 {
		t.Fatalf("signed in %d times, want 1", f.logins)
	}
}

func TestRouterAddress(t *testing.T) {
	for raw, ok := range map[string]bool{
		"http://127.0.0.1:4600":    true,
		"http://192.168.1.10:4600": true,
		"http://100.100.1.1:4600":  true,
		"https://8.8.8.8/app":      true,
		"http://8.8.8.8:4600":      false,
		"192.168.1.10:4600":        false,
		"ftp://192.168.1.10":       false,
	} {
		got, err := cleanRouterURL(context.Background(), raw)
		if (err == nil) != ok {
			t.Errorf("%s: got %q, %v", raw, got, err)
		}
	}
}

func TestStateIsPrivateAndKept(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "tt")
	first, err := loadState(dir)
	if err != nil {
		t.Fatal(err)
	}
	second, err := loadState(dir)
	if err != nil || second.Password != first.Password || first.Password == "" {
		t.Fatalf("password not kept: %v", err)
	}
	info, err := os.Stat(first.path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("mode is %v", info.Mode().Perm())
	}
}

func TestShareAddress(t *testing.T) {
	urls := `["http://192.168.1.5:7722"]`
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Potluck") != "1" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write([]byte(`{"main":{"shareURLs":` + urls + `,"shareKey":"k"}}`))
	}))
	defer control.Close()
	e := newEngine(control.URL)
	check := func(address, want string) {
		t.Helper()
		got, err := e.share(context.Background(), address)
		if err != nil || got.url != want || got.key != "k" {
			t.Fatalf("got %+v, %v, want %s", got, err, want)
		}
	}
	check("", "http://192.168.1.5:7722/v1")
	check("http://pool.example/v1/", "http://pool.example/v1")
	urls = "null"
	check("http://pool.example", "http://pool.example/v1")
	if _, err := e.share(context.Background(), ""); err == nil {
		t.Fatal("shared with no address")
	}
}
