package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// router talks to a NeoRouter.
type router struct {
	base     string
	client   *client
	username string
	password string
}

func newRouter(base string) *router {
	return &router{base: base, client: &client{base: base, header: http.Header{}}}
}

func localRouterURL() string {
	port := os.Getenv("NEOROUTER_PORT")
	if port == "" {
		port = "4600"
	}
	return "http://127.0.0.1:" + port
}

// routerEnv keeps this router's data apart from any other NeoRouter install and
// turns its anonymous statistics off unless the person set that themselves.
func routerEnv(dir string) []string {
	env := []string{"NEOROUTER_HOME=" + filepath.Join(dir, "router")}
	if os.Getenv("ANALYTICS_ENABLED") == "" {
		env = append(env, "ANALYTICS_ENABLED=false")
	}
	if self, err := os.Executable(); err == nil && os.Getenv("NEOROUTER_APP_DIR") == "" {
		if self, err = filepath.EvalSymlinks(self); err == nil {
			env = append(env, "NEOROUTER_APP_DIR="+filepath.Join(filepath.Dir(self), "router-app"))
		}
	}
	return env
}

// cleanRouterURL accepts https anywhere, and plain http only on a private
// network, since a password and a key are about to be sent to it.
func cleanRouterURL(ctx context.Context, raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "", errors.New("the router address should look like http://192.168.1.10:4600")
	}
	if u.Scheme == "http" {
		addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", u.Hostname())
		if err != nil {
			return "", err
		}
		for _, addr := range addrs {
			if !private(addr.Unmap()) {
				return "", errors.New("use an https address for a router outside your private network")
			}
		}
	}
	return u.Scheme + "://" + u.Host, nil
}

var tailscale = netip.MustParsePrefix("100.64.0.0/10")

func private(addr netip.Addr) bool {
	return addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || tailscale.Contains(addr)
}

func (r *router) running(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return r.client.do(ctx, http.MethodGet, "/api/v1/auth/options", nil, nil) == nil
}

type session struct {
	Session struct {
		Token string `json:"token"`
	} `json:"session"`
	TwoFactorRequired bool `json:"twoFactorRequired"`
}

func (r *router) use(s session) error {
	if s.TwoFactorRequired {
		return errors.New("that account uses two-factor sign-in, which this command can't do. Run \"teamthink details\" and add the pool in the router's dashboard")
	}
	if s.Session.Token == "" {
		return errors.New("the router didn't return a session")
	}
	r.client.header.Set("Authorization", "Bearer "+s.Session.Token)
	return nil
}

func (r *router) signIn(ctx context.Context, username, password string) error {
	r.username, r.password = username, password
	r.client.header.Del("Authorization")
	var s session
	if err := r.client.do(ctx, http.MethodPost, "/api/v1/auth/login",
		map[string]string{"account": username, "password": password}, &s); err != nil {
		return err
	}
	return r.use(s)
}

// signInLocal signs in to the router Team Think runs, creating the first
// account, which NeoRouter makes the administrator, on a new install.
func (r *router) signInLocal(ctx context.Context, st *state) error {
	err := r.signIn(ctx, st.Username, st.Password)
	var refused *apiError
	if err == nil || !errors.As(err, &refused) || refused.status != http.StatusUnauthorized {
		return err
	}
	var s session
	if err := r.client.do(ctx, http.MethodPost, "/api/v1/auth/register", map[string]string{
		"username": st.Username, "email": st.Username + "@teamthink.local", "password": st.Password,
	}, &s); err != nil {
		return fmt.Errorf("could not sign in to the router at %s. If it's your own NeoRouter, use \"teamthink provide\" with your username instead: %w", r.base, err)
	}
	return r.use(s)
}

// call repeats a request once with a new session when the old one has expired.
func (r *router) call(ctx context.Context, method, path string, in, out any) error {
	err := r.client.do(ctx, method, path, in, out)
	var refused *apiError
	if errors.As(err, &refused) && refused.status == http.StatusUnauthorized {
		if err := r.signIn(ctx, r.username, r.password); err != nil {
			return err
		}
		return r.client.do(ctx, method, path, in, out)
	}
	return err
}

type account struct {
	ID      string  `json:"id"`
	Label   string  `json:"label"`
	BaseURL *string `json:"baseUrl"`
}

// putAccount adds the pool as a provider, or updates it when a provider with
// the same label or address exists. It returns the provider's id.
func (r *router) putAccount(ctx context.Context, label, baseURL, secret string) (string, error) {
	definition, err := r.definition(ctx)
	if err != nil {
		return "", err
	}
	var list struct {
		Accounts []struct {
			account
			DefinitionID string `json:"definitionId"`
		} `json:"accounts"`
	}
	if err := r.call(ctx, http.MethodGet, "/api/v1/providers/accounts", nil, &list); err != nil {
		return "", err
	}
	body := map[string]any{"label": label, "baseUrl": baseURL}
	if secret != "" {
		body["secret"] = secret
	}
	for _, a := range list.Accounts {
		if a.DefinitionID != definition || a.Label != label && (a.BaseURL == nil || *a.BaseURL != baseURL) {
			continue
		}
		return a.ID, r.call(ctx, http.MethodPatch, "/api/v1/providers/accounts/"+url.PathEscape(a.ID), body, nil)
	}
	body["definitionId"] = definition
	// A pool answers one conversation at a time. Telling the router lets it send
	// the next one to another pool.
	body["concurrent"] = 1
	var created struct {
		Account account `json:"account"`
	}
	if err := r.call(ctx, http.MethodPost, "/api/v1/providers/accounts", body, &created); err != nil {
		return "", err
	}
	return created.Account.ID, nil
}

// definition is the Team Think provider type, or the generic one on a NeoRouter
// that doesn't have it.
func (r *router) definition(ctx context.Context) (string, error) {
	var list struct {
		Definitions []struct {
			ID string `json:"id"`
		} `json:"definitions"`
	}
	if err := r.call(ctx, http.MethodGet, "/api/v1/providers/definitions", nil, &list); err != nil {
		return "", err
	}
	for _, d := range list.Definitions {
		if d.ID == "teamthink" {
			return d.ID, nil
		}
	}
	return "custom_openai", nil
}

func (r *router) sync(ctx context.Context, accountID string) error {
	return r.call(ctx, http.MethodPost, "/api/v1/providers/accounts/"+url.PathEscape(accountID)+"/sync", nil, nil)
}

func (r *router) createKey(ctx context.Context, name string) (string, error) {
	var created struct {
		Secret string `json:"secret"`
	}
	if err := r.call(ctx, http.MethodPost, "/api/v1/keys", map[string]string{"name": name}, &created); err != nil {
		return "", err
	}
	if created.Secret == "" {
		return "", errors.New("the router didn't return an API key")
	}
	return created.Secret, nil
}
