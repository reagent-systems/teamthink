package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// state is what Team Think remembers between runs. It holds secrets, so only
// the current user can read the file.
type state struct {
	path     string
	Username string `json:"username"`
	Password string `json:"password"`
	APIKey   string `json:"apiKey,omitempty"`
}

func loadState(dir string) (*state, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	st := &state{path: filepath.Join(dir, "teamthink.json")}
	raw, err := os.ReadFile(st.path)
	if errors.Is(err, fs.ErrNotExist) {
		secret := make([]byte, 24)
		if _, err := rand.Read(secret); err != nil {
			return nil, err
		}
		st.Username = "teamthink"
		st.Password = base64.RawURLEncoding.EncodeToString(secret)
		return st, st.save()
	}
	if err != nil {
		return nil, err
	}
	return st, json.Unmarshal(raw, st)
}

func (st *state) save() error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := st.path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, st.path)
}
