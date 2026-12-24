package main

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"
)

// Potluck's fixed addresses on the computer that runs it.
const (
	engineControlURL = "http://127.0.0.1:7716"
	engineAPIURL     = "http://127.0.0.1:7720/v1"
)

// engine talks to a Potluck main computer.
type engine struct {
	control *client
	api     *client
}

func newEngine(control string) *engine {
	return &engine{
		control: &client{base: control, header: http.Header{"X-Potluck": {"1"}}},
		api:     &client{base: engineAPIURL},
	}
}

type engineState struct {
	Main *struct {
		ShareURLs []string `json:"shareURLs"`
		ShareKey  string   `json:"shareKey"`
	} `json:"main"`
}

func (e *engine) state(ctx context.Context) (engineState, error) {
	var st engineState
	return st, e.control.do(ctx, http.MethodGet, "/api/state", nil, &st)
}

func (e *engine) running(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_, err := e.state(ctx)
	return err == nil
}

// requireMain checks that this computer runs the pool. A helper has no API.
func (e *engine) requireMain(ctx context.Context) error {
	st, err := e.state(ctx)
	if err != nil {
		return err
	}
	if st.Main == nil {
		return errors.New("Potluck on this computer isn't set up as the main computer. Run this on the main one")
	}
	return nil
}

type shared struct{ url, key string }

// share lets other devices on this computer's home network and Tailscale use
// the pool with a key. Potluck never listens on public addresses. address
// replaces the one Potluck reports, for a pool reached some other way.
func (e *engine) share(ctx context.Context, address string) (shared, error) {
	if err := e.control.do(ctx, http.MethodPost, "/api/share", map[string]bool{"On": true}, nil); err != nil {
		return shared{}, err
	}
	st, err := e.state(ctx)
	if err != nil {
		return shared{}, err
	}
	if st.Main == nil || st.Main.ShareKey == "" {
		return shared{}, errors.New("Potluck didn't turn sharing on")
	}
	if address == "" {
		if len(st.Main.ShareURLs) == 0 {
			return shared{}, errors.New("this computer has no home-network or Tailscale address to share the pool on")
		}
		address = st.Main.ShareURLs[0]
	}
	address = strings.TrimSuffix(strings.TrimRight(address, "/"), "/v1")
	return shared{url: address + "/v1", key: st.Main.ShareKey}, nil
}

// models lists what the pool can run now.
func (e *engine) models(ctx context.Context) ([]string, error) {
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := e.api.do(ctx, http.MethodGet, "/models", nil, &list); err != nil {
		return nil, err
	}
	ids := []string{}
	for _, m := range list.Data {
		ids = append(ids, m.ID)
	}
	sort.Strings(ids)
	return ids, nil
}
