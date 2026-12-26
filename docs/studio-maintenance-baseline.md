# Studio maintenance baseline

## Formatting and dependencies

- Check selected Python files with `make format-check FILES='core/models/cache.py'` from the repository root. Without Make, use the project Python environment and run `python -m ruff format --check -- core/models/cache.py`. To apply formatting, omit `--check`. Keep any existing unrelated formatting churn out of functional changes. CI does not enforce this optional formatter check.
- The existing verification suite runs Web `npm audit --audit-level=high`. Triage production dependencies separately from development-only dependencies. Review Python's resolved installation, not just the ranges in `requirements.txt`, and audit the Rust lockfile and GitHub Actions separately. These are follow-up checks, not all currently enforced in CI.
- Start with confirmed affected versions and their smallest supported fixes. Keep Torch/CUDA and other runtime upgrades separate from routine dependency PRs; verify the actual Apple Silicon and Windows runtimes before rollout. Do not use blanket forced upgrades as a substitute for triage.
- Review model and asset provenance separately. Keep private outputs, model weights, local configuration and endpoint details out of public PRs.

## Performance: local comparison, not a release benchmark

1. Record the commit, device/OS, model and driver/backend (CUDA or MPS), precision, seed, size, steps, and active queue. Use the same setup and a benign reference prompt for baseline and candidate; compare within the same device.
2. Separate first model load, first generation and warm generation. For the warm case use three runs and record the median. Preserve one comparable output to catch quality regressions.
3. Record peak memory, memory just before the first load, and memory after the configured idle interval plus one reaper interval. On CUDA capture process GPU memory; on Apple Silicon capture MPS allocation/driver memory if available and observe memory pressure and swap-outs. Cache-entry counts and allocator bytes are different metrics.
4. Switch from model A to B, then verify B can save an output. Record switch time, failures and any effect on queued work. Use an isolated service or stop at a safe boundary if another job is running; do not launch a second heavy workload to benchmark a busy machine.
5. Test sleep/reconnect and cancellation separately from raw speed. Verify existing jobs are not duplicated and that the UI reports the actual state. Record known gaps explicitly.

Prioritize failures that prevent a model switch or lose a job, then idle memory, then repeatable speed wins that retain acceptable output quality. Keep baselines and acceptance thresholds per device; one smoke run does not establish a speed improvement.
