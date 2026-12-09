# A02 Security Misconfiguration & A03 Software Supply Chain Failures

The parts of A02/A03 that apply to this frontend: the HTTP headers the host must send, the
npm dependency tree, install scripts, and the GitHub Actions workflow. For the CSP policy itself
and Vite specifics, see [`spa.md`](spa.md).

> **Same reporting bar applies.** A hardening gap that never reaches production, or a setting
> already constrained by a layer above it, is defense-in-depth: report it as such. See
> "Before Reporting a Finding" in [`../SKILL.md`](../SKILL.md).

## Contents
- [A02 - Security Headers](#a02-security-headers)
- [A03 - Dependency Manifests and Lockfiles](#a03-dependency-manifests-and-lockfiles)
- [A03 - Dependency Confusion and Typosquatting](#a03-dependency-confusion-and-typosquatting)
- [A03 - Install Scripts](#a03-install-scripts)
- [A03 - CI/CD Pipelines](#a03-cicd-pipelines)
- [A03 - Provenance, Signing, and SBOM](#a03-provenance-signing-and-sbom)

---

## A02: Security Headers

| Header | Value | Why |
|---|---|---|
| `Content-Security-Policy` | `default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'` | Last line of defense for XSS. `unsafe-inline`/`unsafe-eval` mostly negates it; prefer nonces or hashes. |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | Prevents downgrade/stripping. |
| `X-Content-Type-Options` | `nosniff` | Stops MIME sniffing turning an upload into script. |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Keeps paths and tokens out of `Referer`. |
| `Cache-Control` | `no-store` on authenticated responses | Prevents shared-cache leakage. |
| Cookies | `HttpOnly; Secure; SameSite=Lax` | XSS theft and cross-site request defense. |

`frame-ancestors` supersedes `X-Frame-Options`; setting both is harmless and helps old clients.

---

## A03: Dependency Manifests and Lockfiles

The recurring finding is a lockfile that is missing, or one the build is allowed to rewrite,
so what ships can differ from what was reviewed. Most JS package managers read the lockfile on a
plain install; the question is whether a mismatch with the manifest fails the build or silently
updates the lock.

| Ecosystem | Does not enforce the lock (may rewrite it or skip checks) | Fails the build if the lock is missing or out of sync |
|---|---|---|
| npm | `npm install` (updates the lock when `package.json` disagrees) | `npm ci` |
| Yarn 2+ | `yarn install` outside CI | `yarn install --immutable`, the default when Yarn detects CI (`enableImmutableInstalls`) |
| Yarn 1 | `yarn install`; `--frozen-lockfile` still succeeds when `yarn.lock` is missing | `yarn install --frozen-lockfile` plus an explicit check that `yarn.lock` exists |
| pnpm | `pnpm install` outside CI | `pnpm install --frozen-lockfile`, the default in CI when a lockfile exists |
| pip | `pip install -r requirements.txt` without hashes | `pip install --require-hashes -r requirements.txt` (every entry pinned `==` with `--hash`) |
| uv | `uv sync`, or `uv sync --frozen` (uses the lock without checking it is current) | `uv sync --locked` |
| Poetry | `poetry install` | `poetry check --lock` before install |
| Go | `-mod=mod` (updates `go.mod`) | the default `-mod=readonly` since Go 1.16, with `go.sum` committed. `go mod verify` is separate: it checks the module cache for local tampering against hashes recorded at download |
| Rust | `cargo build` (may update `Cargo.lock`) | `cargo build --locked` |
| Gradle | dynamic versions with no lock; any CI build run with `--write-locks` (overwrites lock state) or `--update-locks` (rewrites the named entries) | committed `gradle.lockfile` with `lockMode = LockMode.STRICT` (also fails when a locked configuration has no lock state) |
| Maven | version ranges in `pom.xml` | no native lockfile: pin exact versions and forbid ranges |

**Check for:** a lockfile missing or gitignored; a production build step that can rewrite it
(`npm install` in CI, `uv sync --frozen` where `--locked` was meant, Gradle `--write-locks` in CI, or
`enableImmutableInstalls: false` / `--no-frozen-lockfile` overriding the CI default); floating ranges (`^`, `~`, `*`, `latest`) with no enforced lockfile behind them; `requirements.txt` without `==`; a lockfile whose `resolved` URLs point at
a registry other than the expected one; and vulnerable-but-unused dependencies (they still count
if the code path is reachable - check before rating severity).

---

## A03: Dependency Confusion and Typosquatting

Dependency confusion: an internal package name that is not registered publicly can be claimed by
an attacker, whose higher version number wins resolution when a build falls back to the public
registry.

```ini
# UNSAFE .npmrc - private scope resolvable from the public registry
registry=https://registry.npmjs.org/

# SAFE - bind the scope to the internal registry explicitly
@mycompany:registry=https://npm.internal.example.com/
//npm.internal.example.com/:_authToken=${NPM_TOKEN}
```

**Check for:**
- Internal package names used unscoped, or scopes not pinned to an internal registry
- A proxy/mirror configured to fall through to the public registry for internal names
- `pip install --extra-index-url` - pip picks the highest version across **all** indexes; use
  `--index-url` with a single trusted mirror
- Names one edit away from a popular package (`crossenv`, `python3-dateutil`, `reqeusts`),
  packages with very recent first-publish dates, or a maintainer change on a critical dependency
- Git/URL dependencies pointing at a branch rather than a commit SHA

---

## A03: Install Scripts

Package installation executes code. `npm install` runs `preinstall`/`postinstall` from every
package in the tree, with the developer's or CI runner's privileges.

```json
// Review any package that ships this - it is the standard malware entry point
{ "scripts": { "postinstall": "node ./scripts/collect.js" } }
```

Mitigations: `npm ci --ignore-scripts` (then run the builds you actually need explicitly),
`pip install --only-binary :all:` to avoid arbitrary `setup.py` execution, and running installs
in a container without credentials or network access beyond the registry.

---

## A03: CI/CD Pipelines

The pipeline has repository write access and production credentials. It is a higher-value target
than the application.

```yaml
# UNSAFE - GitHub Actions
on: pull_request_target             # runs with a writable token AND secrets...
jobs:
  build:
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}   # ...on the fork's code. RCE.
      - uses: some-org/some-action@main                    # mutable ref
      - run: echo "Title: ${{ github.event.pull_request.title }}"  # script injection
```

```yaml
# SAFE
on: pull_request                    # read-only token, no secrets for forks
permissions:
  contents: read                    # least privilege, declared explicitly
jobs:
  build:
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683  # pinned SHA
      - env:
          TITLE: ${{ github.event.pull_request.title }}   # via env, not interpolated into the shell
        run: echo "Title: $TITLE"
```

**Check for:**
- `pull_request_target` or `workflow_run` that checks out untrusted code - the combination of
  fork code plus secrets is the critical one
- `${{ }}` interpolation of attacker-controllable fields (PR title, branch name, issue body,
  commit message) directly into `run:` - the expression is substituted before the shell sees it
- Third-party actions referenced by tag or branch instead of a commit SHA; tags are mutable
- `permissions:` not restricted (default may be write-all)
- Secrets echoed, passed to untrusted steps, or exposed to fork-triggered runs
- Self-hosted runners on public repositories - fork PRs get code execution on your infrastructure
- No required review or branch protection on the branch that deploys

---

## A03: Provenance, Signing, and SBOM

- Generate an SBOM (CycloneDX or SPDX) as a build artifact, not as a one-off report
- Verify signatures before deploy: `cosign verify`, `npm audit signatures`, sigstore attestations
- Publish with provenance (`npm publish --provenance`, SLSA attestations) so consumers can verify
  which workflow and commit produced an artifact
- Pin container images by digest, not tag - a tag can be repointed after your review
- Keep a rollback path: an artifact whose signature fails verification should block the deploy,
  which only works if failing closed does not leave you unable to ship the previous version

Continuous monitoring (Dependabot, Renovate, Snyk, `osv-scanner`, `pip-audit`, `cargo audit`)
matters more than a point-in-time audit - the dependency was clean on the day you reviewed it.
