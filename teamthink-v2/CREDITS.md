# Credits

Team Think V2 is built from two open-source projects.

## Potluck, by Fourcher

`engine/` is the source of [Potluck](https://github.com/Fourcher/potluck) at commit `900242fd0d4fb05cd6d86999551e68bee25dd6de`. It splits one AI model across several computers. It's under the MIT license, copyright (c) 2026 Fourcher. See [engine/LICENSE](engine/LICENSE).

Changes: `aux.go` is renamed to `auxiliary.go`, because Windows can't check out a file named `aux`. The `.github` folder is left out.

Potluck runs models with [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT), which it downloads when it needs it.

## NeoRouter, by Neo and NeoLabs Systems

`router/` is the source of [NeoRouter](https://github.com/NeoLabs-Systems/NeoRouter) at commit `cdcf1fe22953124e1da6c94de142f8eba9cf2ddf`. It gives apps one address for many AI providers. It's under the AGPL-3.0-only license. See [router/LICENSE](router/LICENSE). Its [README](router/README.md) lists the data and word lists it includes from others.

Changes: Team Think is added to the built-in providers in `router/internal/providers/definitions.json`, with its test fixture. The sample Slack address in the secret-detection tests is replaced with an obviously fake one, because GitHub's push check takes the original for a real secret. Left out are `.github`, the docs images, videos and API pages, and the web app's unused renderer builds and debug symbols.

Neither project's authors endorse or maintain Team Think.
