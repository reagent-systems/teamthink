# TeamThink threat model (ROADMAP #97)

## Assets

- User prompts and model outputs (P2P mesh, optionally persisted in Platform DO)
- Room encryption keys (`?k=` query param, localStorage)
- API keys and auth tokens
- Webhook URLs and secrets

## Trust boundaries

1. **Browser peers** — WebRTC data channels; encrypted when room key is shared
2. **Signaling Worker** — sees room/peer ids and SDP; not prompt content on encrypted channels
3. **Platform DO** — auth, room state, webhooks; requires a signed token; room data needs room membership, and settings, audit log and user list need `ADMIN_TOKEN`
4. **Desktop gateway** — localhost :11434; optional API key

## Primary risks

| Risk | Mitigation |
|------|------------|
| Signaling abuse | App Check, rate limits, quotas |
| Malicious peer | Pipe frame checksums, peer quarantine (future) |
| Token theft | Signed tokens that last 30 days, HTTPS only in production |
| Signing in as someone else | Guest accounts only, until email or provider checks exist |
| Session listed publicly | Anyone with a session link, or who finds it in the live list, can join and read its saved chats |
| Webhook SSRF | URL validation on subscribe (future hardening) |

## Dependency supply chain

SBOM generated in CI (`.github/workflows/sbom.yml`). Report issues via GitHub Security Advisories.
