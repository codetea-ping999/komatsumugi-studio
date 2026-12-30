---
name: studio-frontend-design
description: Use for Creative AI Studio web UI implementation, review, responsive layout, accessibility, CSS, design tokens, or visual QA. Read the repository design contract before editing and require real rendered evidence. Do not use for unrelated backend-only work.
---

# Studio frontend design

This is the shared, project-scoped procedure for any Studio frontend change or review. It does not authorize broader edits, third-party services, live-data access, deployments, dependency installation, or GitHub writes. Respect the user's scope, repository agent instructions, isolated worktrees, and existing release/security gates.

## 1. Read the contract before editing

From the repository root, read `DESIGN.md`, `AGENTS.md`, `docs/design-system.md`, `docs/ui-principles.md`, `docs/design-directions.md`, and the relevant existing code. For tokens, inspect `apps/web/src/styles.css` (`:root`) and the actual theme overrides in `apps/web/src/theme-hud.css`. Root DESIGN.md is the current visual contract: it documents the single primary reference (Fluent 2) and Studio's existing HUD/creative-workbench identity. The other documents provide product context and interaction guidance. DESIGN.md and the current CSS define exact implementation values and scoped legacy/HUD exceptions; the other documents describe product intent. If a difference is not explained by an explicit exception or DESIGN.md is missing, stop and report the design-contract gap. Do not copy any reference product's branded visuals.

Identify the affected screens, user action, current theme, component boundaries, and acceptance conditions. Capture baseline rendered views when available. Prefer the smallest change that solves the task. Do not alter an unrelated workflow, API, runtime, or content merely to make a screenshot nicer.

## 2. Keep one token system

Use semantic CSS custom properties from the canonical source in `apps/web/src/styles.css` for color, spacing, type, radius, control height, borders, layer/interaction states and motion. Inspect existing tokens and their actual values; reuse a matching semantic token or approved alias. Do not add a second spacing/color scale, import a competing design system, or introduce a UI library without explicit approval. Theme overrides change semantic roles where the existing architecture permits it, not geometry or a duplicate token scale.

No component-specific magic colors, arbitrary pixel spacing, or ad hoc radii/type sizes. A fluid constraint, breakpoint, media aspect ratio, image/canvas intrinsic dimension, or 1px hairline may be justified where it represents a technical/content requirement rather than a reusable design choice. Use fluid CSS (e.g. min/max/clamp, percentage, aspect-ratio) where appropriate; explain any necessary literal in review and keep it localized. Add a scoped `/* design-token-exception: technical reason */` to a justified literal. The incremental guard compares supported old/new CSS/TSX literal declarations, grandfathering unchanged occurrences. Its initial CI report is advisory; file/contract validation and guard self-tests stay blocking. Review its findings and unverified cases; it cannot replace manual review. Do not turn the documented token values into a parallel set of constants or duplicate them in this skill. If the token is genuinely missing, propose one shared semantic token and update the visual contract within the approved scope.

## 3. Design hierarchy and workflow before ornament

Keep the creative loop visible: composition/generation, status, comparison, inspection, reuse/export. Put primary actions by their object, use consistent control heights and grouping, and keep the chrome quieter than the generated media. Prefer existing components, predictable grid/alignment, distinct panel roles, and density suitable for repeated production use. Avoid unnecessary gradients, cards, effects, shadows, animations, or font changes. Preserve deliberate existing HUD/palettes and do not apply generic LP patterns to the workbench. Read DESIGN.md §7: use No Slop UI, Impeccable and Emil as review lenses, not install instructions. External skill scripts, dependencies, hooks, API calls and assets are not authorized by a reference. Keep copies of actual fixture evidence and do not exaggerate maturity. Preserve Japanese labels, localization, and real application semantics.

## 4. Design interaction states, not a single happy screenshot

Review initial, loading, empty, disabled, error, busy/success, long-text and large-list states, wherever applicable. Preserve the actual model/runtime and job status; do not show fake output, hide failure details, or imply an operation completed when it has not. Keep controls accessible and preserve keyboard/mouse behavior, focus restoration, cancellation, and meaningful recovery. Review state changes, not only static visuals. Use synthetic test data and an isolated preview; never inspect private works or run expensive generation just to fill an empty screen.

## 5. Responsive and accessibility gate

For each affected screen or representative state, inspect the actual rendered result at viewport widths **390, 768, 1280, 1440 CSS px**. Capture screenshots with recorded height, route, browser, theme and state. Compare the same exact fixtures, scroll/filter/selection and entry point. The current shared-shell routes are create/library/story/compare/setup/new. Test both dark and light when the app exposes them, plus HUD or other supported themes when affected (especially after shared token changes); for an unsupported theme, say N/A with evidence (do not create artificial support). Check actual overflow, wrapping, clipping, grid alignment, stacking, controls, keyboard traversal and visible focus, accessible names/labels, ARIA states, meaningful status without relying on color, and motion/reduced-motion behavior where relevant. Check contrast for changed text and controls against the declared WCAG AA target (normal text 4.5:1, large text 3:1, applicable component/state indicators 3:1). Record measurements or the reason an item is unverified. Avoid mobile-only or desktop-only completion claims.

## 6. Prove completion and report honestly

Use the existing project commands for targeted affected tests, full Web test gate, lint/TypeScript and production build. Inspect the actual visible UI, before/after where feasible. Keep screenshot and interaction evidence for all required sizes/themes, and report pass/fail/N/A/not run per state. Screenshots alone do not prove keyboard/accessibility or behavior; inspect those separately. A green build or CSS/DOM inspection alone does not establish visual correctness.

The dependency-free checks below validate skill wiring and exercise the incremental raw-length review guard, not UI quality:

```bash
python3 .agents/skills/studio-frontend-design/scripts/validate.py --self-test
python3 .agents/skills/studio-frontend-design/scripts/validate.py
python3 .agents/skills/studio-frontend-design/scripts/review_lengths.py --self-test
```

When browser or environment access is missing, complete the permitted code/static checks, name the missing checks, record **HOLD — visual verification incomplete**, and do not call the design complete. Do not start an ordinary server, install a browser/dependency, or drive another provider just to fill a verification gap without authorization.

Report impacted screens, design contract/token usage, any documented literal exceptions, test commands and actual results, rendered evidence links (no private content), and explicit remaining checks. Keep GitHub/release actions governed by the separate approval and release workflow.
