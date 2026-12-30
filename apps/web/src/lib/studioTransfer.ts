import { requestJson } from "../studioClient";

export type StudioInfo = {
  version: string;
  folder: string;
  is_git_checkout: boolean;
  update_command: string;
  uninstall_command: string;
};

export type UpdateCheck = {
  current: string;
  latest: string;
  is_newer: boolean;
  page_url: string;
};

export type ImportPlan = {
  folder: string;
  version: string | null;
  works: number;
  new_works: number;
  projects: number;
  stories: number;
  loras: number;
  unfinished_jobs: number;
  unsafe_records: number;
  missing_files: number;
  copy_bytes: number;
  free_bytes: number;
  models: { model_id: string; display_name: string; size_bytes: number }[];
  settings_carried: string[];
  settings_kept: string[];
  settings_skipped: string[];
};

export type StudioTask = {
  id: string;
  kind: "import" | "pack";
  status: "running" | "done" | "failed" | "cancelled";
  step: "preparing" | "files" | "records" | "models";
  done: number;
  total: number;
  error_code: string | null;
  message: string;
  result: {
    works_added?: number;
    unreadable_jobs?: number;
    settings_applied?: string[];
    models_added?: string[];
    models_failed?: string[];
    folder?: string;
  };
};

/** The calls the panel makes; tests pass a fake. */
export type StudioTransferClient = {
  info: () => Promise<StudioInfo>;
  checkUpdate: () => Promise<UpdateCheck>;
  pickFolder: () => Promise<string | null>;
  inspect: (sourcePath: string) => Promise<ImportPlan>;
  startImport: (
    sourcePath: string,
    options: { settings: boolean; models: boolean },
  ) => Promise<StudioTask>;
  startPack: (destinationPath: string, models: boolean) => Promise<StudioTask>;
  task: () => Promise<StudioTask | null>;
  cancel: () => Promise<StudioTask | null>;
};

function post<T>(path: string, body?: unknown): Promise<T> {
  return requestJson<T>(path, {
    method: "POST",
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

export const apiStudioTransferClient: StudioTransferClient = {
  info: () => requestJson<StudioInfo>("/studio/info"),
  checkUpdate: () => post<UpdateCheck>("/studio/update-check"),
  pickFolder: async () =>
    (await post<{ path: string | null }>("/studio/pick-folder")).path,
  inspect: (sourcePath) => post<ImportPlan>("/studio/import/inspect", { source_path: sourcePath }),
  startImport: (sourcePath, options) =>
    post<StudioTask>("/studio/import", {
      source_path: sourcePath,
      include_settings: options.settings,
      include_models: options.models,
    }),
  startPack: (destinationPath, models) =>
    post<StudioTask>("/studio/pack", {
      destination_path: destinationPath,
      include_models: models,
    }),
  task: () => requestJson<StudioTask | null>("/studio/task"),
  cancel: () => post<StudioTask | null>("/studio/task/cancel"),
};

/** Error codes of the /studio routes, in words that say what to do next. */
export const studioErrorText: Record<string, string> = {
  invalid_source: "フォルダが見つかりません。場所を確かめてください。",
  not_a_studio:
    "Studio のフォルダではありません。前の Studio のフォルダか、引っ越し用に作ったフォルダを選んでください。",
  no_works: "このフォルダには作品の記録がありません。",
  same_studio: "いま使っている Studio です。別の Studio のフォルダを選んでください。",
  newer_version:
    "新しい版の Studio で作った作品のため、取り込めません。先にこの Studio を更新してください。",
  source_running: "取り込み元の Studio が動いています。止めてから、もう一度押してください。",
  unsupported_layout:
    "保存先の設定（.env）が標準と違うため、取り込めません。手順書の手作業の方法を使ってください。",
  unreadable_database: "作品の記録を読めませんでした。フォルダが途中までのコピーでないか確かめてください。",
  insufficient_space: "空き容量が足りません。ディスクの空きを増やしてから、もう一度押してください。",
  invalid_destination: "ここには作れません。Studio のフォルダの外にある、既存のフォルダを選んでください。",
  settings_failed: "作品は取り込みましたが、設定を書き込めませんでした。",
  update_unreachable: "GitHub に接続できませんでした。インターネット接続を確認して、もう一度押してください。",
  picker_unavailable: "この環境ではフォルダ選択の画面を開けません。場所を直接入力してください。",
  picker_timeout: "フォルダ選択の画面が開いたままでした。もう一度押してください。",
  copy_failed: "コピーの途中で失敗しました。途中までのコピーは消しました。",
  busy: "別のコピーが動いています。終わってから押してください。",
};

export function formatSize(bytes: number): string {
  const gigabytes = bytes / 1024 ** 3;
  return gigabytes >= 0.1 ? `${gigabytes.toFixed(1)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}
