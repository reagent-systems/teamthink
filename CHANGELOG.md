# Changelog

All notable changes to TeamThink follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Security

- Email, Google, GitHub and SSO sign-in are off. They let anyone sign in as any email address without proving it was theirs. Guest sign-in still works.
- The server no longer falls back to a signing secret that's published in this repo. Sign-in stays off until `AUTH_SECRET` is set to 32 or more characters.
- Settings, the audit log, the user list and the compliance export need the new `ADMIN_TOKEN`. Before, any guest could use them.
- A room's saved chats, member list and presence are only for people who joined the room. Viewers can't change saved chats.
- People can't make themselves a room's owner or admin, and an owner who comes back is still the owner.
- Teams and uploaded files are only visible to their own people.
- Room-created notices need the room's owner. They no longer go to other people's webhooks, which gave away session links.
- Nobody can fake who is in a room through the API.

### Added

- Team Think V2 in `teamthink-v2/`: Potluck by Fourcher and NeoRouter by Neo and NeoLabs Systems, with a program that connects them and adds your computers to a NeoRouter as a provider.
- A `/download` page with Fourcher's Potluck installers for Mac and Windows, linked from the homepage.
- Tests for who can reach what on the signaling server (`npm test` in `worker/`).

### Fixed

- The signaling server builds again. A syntax error in the sign-in code stopped it from deploying.
- Opening a session signs you in once. It could sign you in twice at the same time, and the session's creator lost the owner role.
- `/turn/credentials` no longer crashes when no TURN server is set.
- The Docker setup passes its secrets to the signaling server. Before, they were ignored.

### Changed

- The admin page asks for the admin token, and doesn't store it.
- Website checks skip `teamthink-v2/`.

## 0.15.0 — Phase 6: enterprise, PWA, self-host

- Docker Compose and Helm chart for self-host omnibus
- PWA manifest and service worker for installable mobile/desktop web
- SSO/SAML stub, SCIM user list, Stripe billing meter hook
- Data residency and compliance audit export API
- Air-gapped model mirror settings
- i18n messages (en, es, de, ja)
- Status page for signaling SLA
- SBOM generation in CI

## 0.14.0 — Phase 5: developer platform & integrations

- OpenAPI spec (`/openapi.yaml`, `/openapi.json`)
- MCP server export (`/mcp` on Worker and desktop gateway)
- Webhooks CRUD and event dispatch
- Integrations panel (embed SDK, Zapier/n8n docs)
- Evaluation harness and dataset sharing
- Plugin marketplace and LoRA adapter hub
- OpenTelemetry-style traces and Prometheus `/metrics`

## 0.13.0 — Phase 4: mesh topology

See RELEASE.md for details.

## 0.12.0 — Phase 3: platform layer

See RELEASE.md for details.
