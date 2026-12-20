# CogVideoX image-to-video pilot

This optional local route consumes a still image already in the Studio Gallery,
from the same project, and a text prompt describing how it should move. It is
not the CogVideoX-2B text-to-video route and does not fall back to storyboard
rendering.

- Use the official [CogVideoX-5B-I2V Diffusers distribution](https://huggingface.co/zai-org/CogVideoX-5b-I2V)
  and review its license before use. Place the Diffusers configs, tokenizer and
  safetensors weights in `models/video/cogvideox-5b-i2v/`. The model is not
  bundled, and Studio never downloads it for this job.
- The pilot requires CUDA and a compatible local PyTorch/Diffusers/Accelerate
  environment. It uses sequential CPU offload; this is not a claim that a
  particular GPU or RAM configuration has been verified. Apple MPS and
  CPU-only machines are not supported by this route.
- `GET /models` reports the model as unavailable if the files, I2V
  architecture, or CUDA runtime are not ready. If installed, submit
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
  rendering, peak memory, latency, and input fidelity require a separate
  on-device test with the official weights.
