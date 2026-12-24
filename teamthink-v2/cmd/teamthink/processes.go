package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

// processes are the programs this run started. Programs that were already
// running are left alone.
type processes struct {
	dir    string
	failed chan error
	group  sync.WaitGroup
}

// start runs a program that sits next to this one, logging to the data folder.
func (p *processes) start(ctx context.Context, name string, args, env []string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if self, err = filepath.EvalSymlinks(self); err != nil {
		return err
	}
	file := name
	if runtime.GOOS == "windows" {
		file += ".exe"
	}
	logPath := filepath.Join(p.dir, name+".log")
	log, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, filepath.Join(filepath.Dir(self), file), args...)
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdout, cmd.Stderr = log, log
	cmd.Cancel = func() error {
		if runtime.GOOS == "windows" {
			return cmd.Process.Kill()
		}
		return cmd.Process.Signal(os.Interrupt)
	}
	cmd.WaitDelay = 20 * time.Second
	if err := cmd.Start(); err != nil {
		log.Close()
		return fmt.Errorf("could not start %s: %w", name, err)
	}
	p.group.Add(1)
	go func() {
		defer p.group.Done()
		defer log.Close()
		err := cmd.Wait()
		if ctx.Err() == nil {
			p.failed <- fmt.Errorf("%s stopped (%v). Its log is %s", name, err, logPath)
		}
	}()
	return nil
}

func (p *processes) wait() { p.group.Wait() }

// until waits for a program to answer, giving up early if one stops.
func (p *processes) until(ctx context.Context, what string, ready func(context.Context) bool) error {
	deadline := time.After(90 * time.Second)
	for !ready(ctx) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-p.failed:
			return err
		case <-deadline:
			return fmt.Errorf("%s didn't start within 90 seconds. Its log is in %s", what, p.dir)
		case <-time.After(300 * time.Millisecond):
		}
	}
	return nil
}
