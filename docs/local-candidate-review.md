# Local still-image shortlist

This opt-in workflow does not upload, copy, delete, rename, or change Studio assets. It does not change the normal Gallery. Only give the report's `shortlist` to a candidate presenter; leave `held` and `rejected` out. Keep manifest and report on your device.

1. Create a trusted local JSON manifest, with paths relative to its folder, for example:
   `{"reference":"reference.png","candidates":[{"id":"take-01","path":"take-01.png"}]}`
2. Run `venv/bin/python -m scripts.review_image_candidates review.json` from the repository root. (Windows: use `venv\Scripts\python.exe`.) Decodable still images without a review initially go to `held`. The report includes the exact reference and candidate SHA-256 values.
3. Compare the two actual images privately. In each entry add `review` with `reference_sha256`, `candidate_sha256` from the report and a `checks` object assigning `pass`, `fail`, or `unknown` separately to `subject_count`, `hair`, `eyes`, `accessories`, and `costume`. For example, if a hat or eyes cannot be seen clearly, use `unknown`; do not assume similarity. Missing checks are unconfirmed. Rerun the command.

Only images with all five explicit passes against those exact image bytes are shortlisted. Replacing either image requires a fresh review. Corrupt or unsupported still files and explicit visual mismatches are excluded. Final selections are still a human decision. Studio's existing technical quality scores measure characteristics like detail and contrast, not character fidelity, and cannot authorize a shortlist entry.
