import type { MediaType, ModelInstallGuide, ModelOption } from "../components/promptFormTypes";

export const learnedVideoSetup = {
  id: "learned-video",
  name: "CogVideoX-2B",
  url: "https://huggingface.co/zai-org/CogVideoX-2b",
  licenseUrl: "https://huggingface.co/zai-org/CogVideoX-2b/blob/main/LICENSE",
  directory: "models/video/cogvideox-2b",
  sizeGiB: 12.8,
} as const;

/** Where to fetch a missing model and which folder it belongs in. */
export function getInstallGuide(
  mediaType: MediaType,
  modelOption: ModelOption,
): ModelInstallGuide | null {
  const normalizedId = modelOption.id.toLowerCase();

  if (mediaType === "image") {
    if (normalizedId.includes("flux-1-dev")) {
      return {
        label: "FLUX.1-dev",
        url: "https://huggingface.co/black-forest-labs/FLUX.1-dev",
        note: "FLUX.1-dev を取得して `models/image/flux-1-dev` に配置します。取得には Hugging Face へのログインと、非商用ライセンスなどの利用条件への同意が必要です。",
      };
    }
    if (normalizedId.includes("ssd-1b")) {
      return {
        label: "SSD-1B",
        url: "https://huggingface.co/segmind/SSD-1B",
        note: "SSD-1B を取得して `models/image/ssd-1b` に配置します。",
      };
    }
    if (normalizedId.includes("anime-sdxl")) {
      return {
        label: "Animagine XL 4.0",
        url: "https://huggingface.co/cagliostrolab/animagine-xl-4.0",
        note: "Animagine XL 4.0 を `models/image/anime-sdxl` に配置します。ほかの SDXL 系アニメモデルも、Diffusers 形式の一式なら使えます。単体の .safetensors ファイルだけでは使えません。",
      };
    }
    if (normalizedId.includes("sdxl")) {
      return {
        label: "Stable Diffusion XL Base 1.0",
        url: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0",
        note: "base model を取得して `models/image/sdxl` に配置します。",
      };
    }
  }

  if (mediaType === "audio") {
    if (normalizedId.includes("voicevox")) {
      return {
        label: "VOICEVOX",
        url: "https://voicevox.hiroshiba.jp/",
        note: "文章の読み上げに使う別のアプリです。インストールして起動してから「再確認」を押すと使えます。",
      };
    }
    if (normalizedId.includes("musicgen-long-form")) {
      return {
        label: "MusicGen Long-form (AudioCraft)",
        url: "https://huggingface.co/facebook/musicgen-small",
        note: "アプリからは準備できません。別途 AudioCraft の導入が必要です。手順は docs/model-download-guide.md にあります。",
      };
    }
    if (normalizedId.includes("musicgen-melody")) {
      return {
        label: "MusicGen Melody",
        url: "https://huggingface.co/facebook/musicgen-melody",
        note: "checkpoint を取得して `models/audio/musicgen-melody` に配置します。",
      };
    }
    if (normalizedId.includes("musicgen-large")) {
      return {
        label: "MusicGen Large",
        url: "https://huggingface.co/facebook/musicgen-large",
        note: "checkpoint を取得して `models/audio/musicgen-large` に配置します。",
      };
    }
    if (normalizedId.includes("musicgen-medium")) {
      return {
        label: "MusicGen Medium",
        url: "https://huggingface.co/facebook/musicgen-medium",
        note: "アプリからはダウンロードできません。ふだんは MusicGen Small で作れます。使う場合は配布元から一式を取得して `models/audio/musicgen-medium` に配置します。",
      };
    }
    if (normalizedId.includes("musicgen-small")) {
      return {
        label: "MusicGen Small",
        url: "https://huggingface.co/facebook/musicgen-small",
        note: "checkpoint を取得して `models/audio/musicgen-small` に配置します。",
      };
    }
  }

  if (mediaType === "video" && normalizedId.includes("wan2.2-ti2v-5b")) {
    return {
      label: "Wan 2.2 5B",
      url: "https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B-Diffusers",
      note: "NVIDIA の GPU がある Windows / Linux 用です。Mac では使えません。",
    };
  }

  if (mediaType === "video" && normalizedId.includes("learned-video")) {
    return {
      label: learnedVideoSetup.name,
      url: learnedVideoSetup.url,
      note: "Diffusers形式のweightを `models/video/cogvideox-2b` に配置します。",
    };
  }

  return null;
}
