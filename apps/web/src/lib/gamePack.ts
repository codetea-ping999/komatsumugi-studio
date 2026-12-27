import { requestJson } from "../studioClient";

export type GameEngine = "unity" | "unreal" | "godot";

export type GamePackResponse = {
  pack_path: string;
  asset_count: number;
  file_count: number;
  size_bytes: number;
  skipped: {
    asset_id: string;
    title: string;
    format: string;
    reason: "missing_file" | "unsupported_format";
  }[];
  non_commercial: string[];
  unknown_terms: string[];
};

export function createGamePack(
  body: { engine: GameEngine; name: string } & ({ asset_ids: string[] } | { project_id: string }),
): Promise<GamePackResponse> {
  return requestJson<GamePackResponse>("/game-packs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
