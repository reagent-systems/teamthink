# Team Think V2

Team Think V2 runs one AI model across the computers you own and gives your apps one API address for it.

It combines two open-source projects:

- `engine/` is [Potluck](https://github.com/Fourcher/potluck) by Fourcher. It splits a model across your computers.
- `router/` is [NeoRouter](https://github.com/NeoLabs-Systems/NeoRouter) by Neo and NeoLabs Systems. It sends each request to your pool or to another provider.
- `cmd/teamthink/` is the program that starts both and connects them.

See [CREDITS.md](CREDITS.md) for versions, licenses and what we changed.

## Start

You need Go 1.27 or later to build it.

```bash
./build.sh
./dist/linux-amd64/teamthink up      # use your platform's folder
```

`up` starts the engine and the router, creates a router account, adds your pool as a provider and prints an API address and key. Open `http://127.0.0.1:7716` to pick a model and add computers. By default the main computer only coordinates, so turn on lending for it there if you want it to run part of the model. The router picks the model up within about 10 seconds of it being ready.

Settings, logs and data are in `~/.teamthink`. The account password and API key are in `teamthink.json` there, which only your user can read.

If Potluck is already running on the computer, `up` uses it.

## Add your pool to another NeoRouter

Run this on the pool's main computer:

```bash
./teamthink provide --router http://192.168.1.10:4600 --user yourname
```

It asks for your NeoRouter password, or reads `TEAMTHINK_ROUTER_PASSWORD`. Then it turns on Potluck's sharing, adds the pool to that router with its key, and keeps the model list current while it runs.

- The router has to reach the pool over your home network or Tailscale. Potluck doesn't listen on public addresses. Use `--address` if it picks the wrong one.
- Your account has to be the router's administrator, because NeoRouter only lets administrators add private addresses.
- It works with a standard NeoRouter too. There the pool is added as a custom OpenAI-compatible provider, and NeoRouter counts it as paid unless you change its billing setting.
- To add a pool by hand, run `./teamthink details` for the address and key.

Each pool answers one conversation at a time. To serve more people at once, connect more pools to the same router.

## Limits

- Only pool computers you trust. Nothing here checks results from other people's machines or pays them.
- It doesn't connect to the Team Think browser grid in the folder above.
- The programs aren't signed, so Mac and Windows warn you the first time you open them.
- The router's anonymous statistics to NeoLabs are off. Set `ANALYTICS_ENABLED=true` to turn them on.

## Test

```bash
go test ./...
(cd engine && go test ./...)
(cd router && go test ./...)
```

## License

Team Think V2 is AGPL-3.0-only. The code in `engine/` stays under its MIT license.
