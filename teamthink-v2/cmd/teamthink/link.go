package main

import (
	"context"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"
)

// link is one pool connected to one router.
type link struct {
	engine    *engine
	router    *router
	label     string
	baseURL   string // where the router reaches the pool
	secret    string
	accountID string
	synced    []string
	known     bool
}

func (l *link) connect(ctx context.Context) error {
	id, err := l.router.putAccount(ctx, l.label, l.baseURL, l.secret)
	if err != nil {
		return fmt.Errorf("could not add the pool to the router: %w", err)
	}
	l.accountID = id
	return nil
}

// refresh tells the router to read the pool's models when they have changed.
func (l *link) refresh(ctx context.Context) error {
	models, err := l.engine.models(ctx)
	if err != nil {
		return err
	}
	if l.known && slices.Equal(models, l.synced) {
		return nil
	}
	if err := l.router.sync(ctx, l.accountID); err != nil {
		return err
	}
	l.synced, l.known = models, true
	if len(models) == 0 {
		fmt.Printf("No model is running yet. Pick one at %s\n", engineControlURL)
	} else {
		fmt.Println("Models available:", strings.Join(models, ", "))
	}
	return nil
}

// watch keeps the router current until ctx ends or a program stops. A failed
// refresh is reported once and tried again.
func (l *link) watch(ctx context.Context, failed <-chan error) error {
	last := ""
	for {
		if err := l.refresh(ctx); err != nil && ctx.Err() == nil {
			if err.Error() != last {
				fmt.Fprintln(os.Stderr, "Could not update the router's model list, trying again:", err)
			}
			last = err.Error()
		} else {
			last = ""
		}
		select {
		case <-ctx.Done():
			return nil
		case err := <-failed:
			return err
		case <-time.After(syncEvery):
		}
	}
}
