# Studio frontend design skill (project scope)

Studio has one canonical procedure, [studio-frontend-design](../.agents/skills/studio-frontend-design/SKILL.md), and one thin Claude-specific adapter. This follows the existing concurrency-safety pattern; do not copy the procedure to separate provider directories. The root [DESIGN.md](../DESIGN.md) and [styles.css](../apps/web/src/styles.css) are the design contract and token implementation. The skill documents how to use and verify them, not a second design system.

## Discovery and invocation

Documented project locations (links checked 2026-12-26; local provider sessions not run in this setup):

| Tool | Project skill path | How to verify / invoke in a trusted project |
|---|---|---|
| [Codex](https://learn.chatgpt.com/docs/build-skills) | `.agents/skills/studio-frontend-design/SKILL.md` | Open project; find the skill in `/skills`, select or mention `$studio-frontend-design`. |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/studio-frontend-design/SKILL.md` | Find in `/skills`; run `/studio-frontend-design`. Adapter loads the canonical procedure. |
| [Muse Code](https://meta-models.github.io/muse-code-sdk/next/guides/extend/skills/) | `.agents/skills/studio-frontend-design/SKILL.md` | From an already trusted project, `muse skills list --source project`; invoke `/studio-frontend-design` where available. |
| [Antigravity](https://antigravity.google/docs/skills/) | `.agents/skills/studio-frontend-design/SKILL.md` | Look in Customizations / Skills; invoke `/studio-frontend-design`. Reload skills or open a new conversation if needed, depending on edition. |
| [OpenCode](https://opencode.ai/docs/skills) | `.agents/skills/studio-frontend-design/SKILL.md` | Confirm that the agent's skill catalog shows it; mention `@studio-frontend-design` or explicitly request loading the skill. |

Muse Code and OpenCode can also inspect Claude-format project directories; any same-name adapter points to the same canonical procedure. If discovery is disabled, ambiguous, overridden by personal configuration, or unavailable, instruct the agent to read the canonical repository file directly. Do not change global provider settings or auto-approve workspace trust. No installations or credentials are required for this patch. Product-specific cloud/IDE availability depends on installed version, workspace trust and permission settings.

### Verify wiring (no dependencies)
From the Studio repository root:

```bash
python3 .agents/skills/studio-frontend-design/scripts/validate.py --self-test
python3 .agents/skills/studio-frontend-design/scripts/validate.py
```

The validator checks the two-field [Agent Skills format](https://agentskills.io/specification), matching directory names, canonical/adaptor references, DESIGN presence, existing documentation, and the CSS token entry point. A missing, whitespace-only, or incompatible required file/contract exits nonzero; the self-test includes negative cases. It does not parse arbitrary YAML, enforce every CSS declaration, attest to a provider loading, or substitute for the real browser and testing gates.

### Read-only activation smoke prompt
Ask each installed tool (from the same project/worktree) to use its explicit invocation above:

> Review the Studio create screen design without changing files. Read the canonical design skill, DESIGN.md and CSS token source. Identify the primary design reference, token file, required viewport widths, keyboard/contrast checks and the behavior when a browser is unavailable. Return paths and evidence; do not start a server, install packages, publish or edit.

Accept only if the response identifies the actual canonical skill and DESIGN contract, uses the one token system, names all four widths, states the rendered-evidence gate and does not falsely claim verification. Record provider, version, project commit, path and output status. Actual activation is a separate smoke test; a file check alone is not proof.

### Visual acceptance template

For each changed screen/state, attach synthetic-data captures and observations for light/dark when supported and HUD when affected, especially if changing shared tokens:

| Screen/state | Theme | 390 | 768 | 1280 | 1440 | Keyboard / contrast / overflow |
|---|---|---|---|---|---|---|
| changed screen | supported theme | NOT RUN | NOT RUN | NOT RUN | NOT RUN | NOT RUN |

Note viewport height, browser/version, route, screenshot link, and why a theme/state is N/A. Verify focus and interactions separately; see [WCAG contrast criteria](https://www.w3.org/TR/WCAG22/). Record lint, typecheck/build, targeted/full Web tests and any unmet checks. If rendered verification is unavailable, the result is HOLD, not visual completion.

## Integration

The A/B foundation migrates selected geometry and type literals to equivalent tokens. Keep existing AGENTS.md/CLAUDE.md instructions and existing concurrency skill unchanged except the canonical pointers. No redesign, production data, merge, or release is implied. The separate C/D/E lane handles actual screen improvements and broader visual QA.

### Incremental raw-length guard

From an isolated checkout, run:

```bash
python3 .agents/skills/studio-frontend-design/scripts/review_lengths.py --self-test
git diff --no-ext-diff --no-textconv --unified=3 BASE...HEAD -- apps/web/src/ > /tmp/studio-design-reviewed.diff
python3 .agents/skills/studio-frontend-design/scripts/review_lengths.py --diff /tmp/studio-design-reviewed.diff --allow-empty
```

Choose verified Git revisions for BASE and HEAD. `--allow-empty` is only for a successfully obtained diff with no changes; a missing diff or malformed diff is not approval. CI runs the same deterministic lint against the actual change range, comparing old/new occurrences within each hunk and grandfathering unchanged literal declarations, even on otherwise modified lines. Ordinary Git metadata-only / binary records produce no text finding; malformed/truncated input exits 2 and must be manually reviewed. CLI exit 1 indicates new matching raw lengths, not all possible violations. During initial rollout, CI posts warnings for guard exit 1 or 2 and does not stop existing PRs on those alerts. Required contract validation, self-tests, git diff retrieval failures, and unexpected execution errors remain blocking. Strong enforcement is a separate decision. The guard detects supported spacing/radius/font-size/control-size declarations and some inline JSX literals; dynamic/multiline outside the bounded context and moving identical declarations within a hunk are manual review. Keep scoped exceptions, token-definition review and actual browser verification separate. Provider discovery and visual harness execution are not implied by a CI pass.

For visual comparison, use a trusted locally available browser and synthetic fixtures; do not start the ordinary app, install packages for a missing test, or expose personal data. The current route list also includes `#/new` (新機能). The full fixture matrix belongs to the following visual-validation phase.
