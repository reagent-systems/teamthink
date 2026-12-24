// Command teamthink runs Team Think V2: the Potluck engine, which splits one
// model across your computers, and NeoRouter, which gives apps one API address.
// It connects the two, and can add this pool to a NeoRouter running elsewhere.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const usage = `Usage:
  teamthink up                 Start the engine and the router, connected to each other
  teamthink provide [flags]    Add this pool as a provider on another NeoRouter
  teamthink details            Print the address and key to add this pool by hand

Run "teamthink provide -h" for its flags.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil && !errors.Is(err, context.Canceled) {
		if !errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(os.Stderr, "teamthink:", err)
		}
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		fmt.Print(usage)
		return nil
	}
	dir, err := dataDir()
	if err != nil {
		return err
	}
	switch args[0] {
	case "up":
		return up(ctx, dir)
	case "provide":
		return provide(ctx, dir, args[1:])
	case "details":
		return details(ctx)
	case "help", "-h", "--help":
		fmt.Print(usage)
		return nil
	}
	return fmt.Errorf("unknown command %q\n\n%s", args[0], usage)
}

// dataDir is where Team Think keeps its settings and both programs' data.
func dataDir() (string, error) {
	if d := os.Getenv("TEAMTHINK_HOME"); d != "" {
		return filepath.Abs(d)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".teamthink"), nil
}

// up starts whatever isn't running yet, connects the engine to the router, and
// keeps the router's model list current until it is stopped.
func up(ctx context.Context, dir string) error {
	st, err := loadState(dir)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	procs := &processes{dir: dir, failed: make(chan error, 2)}
	defer procs.wait()
	defer cancel()

	engine := newEngine(engineControlURL)
	if engine.running(ctx) {
		fmt.Println("Using the Potluck engine that's already running.")
	} else if err := procs.start(ctx, "teamthink-engine",
		[]string{"main", "--no-browser", "--data", filepath.Join(dir, "engine")}, nil); err != nil {
		return err
	}
	if err := procs.until(ctx, "the engine", engine.running); err != nil {
		return err
	}
	if err := engine.requireMain(ctx); err != nil {
		return err
	}

	router := newRouter(localRouterURL())
	if router.running(ctx) {
		fmt.Println("Using the NeoRouter that's already running.")
	} else if err := procs.start(ctx, "teamthink-router", []string{"serve"}, routerEnv(dir)); err != nil {
		return err
	}
	if err := procs.until(ctx, "the router", router.running); err != nil {
		return err
	}
	if err := router.signInLocal(ctx, st); err != nil {
		return err
	}
	link := &link{engine: engine, router: router, label: "Team Think", baseURL: engineAPIURL}
	if err := link.connect(ctx); err != nil {
		return err
	}
	if st.APIKey == "" {
		if st.APIKey, err = router.createKey(ctx, "Team Think"); err != nil {
			return err
		}
		if err := st.save(); err != nil {
			return err
		}
	}

	fmt.Printf(`
Team Think is running.
  Pick a model and add computers:  %s
  Router dashboard:                %s/app
  Dashboard sign-in:               %s, password in %s
  API address for your apps:       %s/v1
  API key:                         %s

Press Ctrl+C to stop.
`, engineControlURL, router.base, st.Username, st.path, router.base, st.APIKey)
	return link.watch(ctx, procs.failed)
}

// provide shares this computer's pool on its private network and adds it to a
// NeoRouter running somewhere else.
func provide(ctx context.Context, dir string, args []string) error {
	fs := flag.NewFlagSet("provide", flag.ContinueOnError)
	routerURL := fs.String("router", "", "address of the NeoRouter, such as http://192.168.1.10:4600")
	user := fs.String("user", "", "your username on that NeoRouter")
	label := fs.String("label", "", "name for this pool in the router (default: this computer's name)")
	address := fs.String("address", "", "address the router should use to reach this pool (default: found automatically)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *routerURL == "" || *user == "" {
		return errors.New("provide needs --router and --user")
	}
	base, err := cleanRouterURL(ctx, *routerURL)
	if err != nil {
		return err
	}
	engine := newEngine(engineControlURL)
	if !engine.running(ctx) {
		return errors.New("the engine isn't running on this computer. Start it with \"teamthink up\" or open Potluck")
	}
	if err := engine.requireMain(ctx); err != nil {
		return err
	}
	if *label == "" {
		*label, _ = os.Hostname()
	}
	password := os.Getenv("TEAMTHINK_ROUTER_PASSWORD")
	if password == "" {
		fmt.Printf("Password for %s (it shows as you type): ", *user)
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil {
			return errors.New("no password given")
		}
		password = strings.TrimRight(line, "\r\n")
	}
	router := newRouter(base)
	if err := router.signIn(ctx, *user, password); err != nil {
		return err
	}
	// Share only after signing in, so a wrong password leaves the pool private.
	share, err := engine.share(ctx, *address)
	if err != nil {
		return err
	}
	link := &link{engine: engine, router: router, label: *label, baseURL: share.url, secret: share.key}
	if err := link.connect(ctx); err != nil {
		return err
	}
	fmt.Printf("%s is now a provider on %s.\nLeave this running to keep the router's model list current. Press Ctrl+C to stop; the pool stays connected.\n", *label, base)
	return link.watch(ctx, nil)
}

// details prints what someone needs to add this pool to a router by hand.
func details(ctx context.Context) error {
	engine := newEngine(engineControlURL)
	if !engine.running(ctx) {
		return errors.New("the engine isn't running on this computer. Start it with \"teamthink up\" or open Potluck")
	}
	if err := engine.requireMain(ctx); err != nil {
		return err
	}
	share, err := engine.share(ctx, "")
	if err != nil {
		return err
	}
	fmt.Printf("Address: %s\nKey:     %s\n\nAnyone with this key who can reach this address can use your pool.\n", share.url, share.key)
	return nil
}

const syncEvery = 10 * time.Second
