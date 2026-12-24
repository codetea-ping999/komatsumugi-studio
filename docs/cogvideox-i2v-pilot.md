# CogVideoX image-to-video pilot

This optional local route consumes a still image already in the Studio Gallery,
from the same project, and a text prompt describing how it should move. It is
not the CogVideoX-2B text-to-video route and does not fall back to storyboard
rendering.

- Use the official [CogVideoX-5B-I2V Diffusers distribution](https://huggingface.co/zai-org/CogVideoX-5b-I2V)
  and review its license before use. Place the Diffusers configs, tokenizer and
  safetensors weights in `models/video/cogvideox-5b-i2v/`. The model is not
  bundled, and Studio never downloads it for this job.
- The pilot runs on an NVIDIA GPU (CUDA, sequential CPU offload) or on Apple
  Silicon with macOS 14 or later (MPS). CPU-only machines are not supported,
  and an MPS failure is reported as a failed job instead of retrying on CPU.
- On MPS all weights stay in unified memory (roughly 21 GB in bfloat16 by
  parameter count, before activations), so a 16 GB Mac is not expected to work.
  No particular GPU, Mac, or RAM configuration has been verified yet.
- Check one machine with `make cogvideox-i2v-smoke IMAGE=path/to/image.png`. It
  prints the device, elapsed time, and output path, and exits with 2 if the
  weights or GPU runtime are not ready.
- `GET /models` reports the model as unavailable if the files, I2V
  architecture, or GPU runtime are not ready. If installed, submit
  `POST /generate/image-to-video`:

  ```json
  {
    "project_id": "prj_example",
    "source_asset_id": "asset_example",
    "prompt": "A steady shot, with grass gently moving in the wind."
  }
  ```

- The single pilot profile is 720×480, 49 frames, 8 fps, and MP4. Studio
  center-crops the source to preserve its aspect ratio instead of stretching
  it. Use `GET /jobs/{job_id}` to track the job; the output is associated with
  its source image in the Gallery.
- The HTTP/queue/Gallery tests use a fake model and encoder. Real CUDA
  and MPS rendering, peak memory, latency, and input fidelity require a separate
  on-device test with the official weights.
