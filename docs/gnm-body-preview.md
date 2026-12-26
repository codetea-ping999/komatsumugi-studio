# GNM Body — experimental opt-in CPU preview

This candidate integrates a fixed synthetic adult body mesh into Studio's 3D
jobs. It is a **static clay GLB**, not a prompt-to-character system, portrait
reconstruction, textured character, rigged avatar, animation, or fitted clothing.
The same identity is used for the neutral and wave poses. Prompt and seed are
saved as job context but do not affect geometry.

## Operator setup (macOS only for now)

Keep GNM code, dependencies and weights outside Studio's ordinary environment.
Only opt in after reviewing the official source and model terms and verifying
the trusted interpreter, dependencies and source revision. This adapter does
not fetch, install, or execute code at discovery. At generation the selected
operator-local interpreter executes our fixed worker; this is not an OS sandbox.
An unavailable bundle stays unavailable and does not affect the procedural
default.

Expected layout under a manually configured absolute path:

- `venv/bin/python` — dedicated Python 3.12+ environment with the GNM NumPy dependencies
- `gnm-src/gnm/shape/gnm_numpy.py` — official trusted source, revision
  `69a73d4e70c0daacdb2af9e71cc8e52260868781`
- `gnm_body.npz` — GNM Body v4 preview, SHA-256
  `262c7a3ff1a3b28926b3b251324a58c465eace7a8d1950c9da28f41db3556353`

The worker verifies checkpoint bytes before loading (copy and hash to a
private temporary directory). Source revision/dependency integrity must be
verified by the operator; runtime discovery only verifies paths, not package
imports. Provenance records the expected revision and
`source_revision_verified: false` (operator trust, not a runtime code attestation). No source, weight or model license file is redistributed in this
candidate; see [official GNM source](https://github.com/google/gnm) for terms
and upstream documentation.

Set `STUDIO_GNM_BODY_ROOT` to that absolute bundle path in an isolated
Studio process environment. The model appears as **GNM Body (experimental /
fixed identity CPU preview)** and is never the default. Select Neutral or
Wave in the 3D panel. The 3D result appears in the existing Library.

The equivalent API request is:

```json
{
  "model_id": "gnm-body-preview",
  "prompt": "Synthetic fixed identity preview",
  "params": {"pose": "wave", "preview_size": 256},
  "output_format": "glb"
}
```

The worker receives only a fixed pose, configured local bundle and temporary
output paths: no prompt, private image, arbitrary model/asset path or
network API. It uses CPU NumPy with a 45-second job-worker deadline and
cooperative cancellation. The deadline applies only to the direct worker,
not descendant processes, and neither RSS nor writes while running are OS
resource-limited. Parent preview rendering is checked for cancellation
before and after rendering, not interrupted mid-render. Studio validates
the bounded fixed-topology geometry before writing its existing GLB/PNG
pair and structural metadata.
GLB quality scores are technical proxies, not artistic ratings. The
3D preview uses a single clay material to make this limited body geometry
explicit. Gallery and job previews label geometry scores as shape checks, use
the raw technical score instead of feedback-calibrated aesthetics, and keep
human expression/prompt-match ratings unassigned until requested. Exact
fixed-identity replay works without a seed while the bundle is available.
Replay preserves identity and pose, not a guarantee of byte-identical output
across changes to the source, dependencies, or platform. Unsupported providers
and invalid GNM settings are rejected before reuse history or a job is created.
Changing pose requires loading the saved settings in the composer and
selecting a new pose. Separate hair/clothes/rigging are out of scope.
