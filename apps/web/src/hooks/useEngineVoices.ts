import { useCallback, useEffect, useState } from "react";
import { fetchEngineVoices, type EngineVoices } from "../lib/engineVoices";

type Loaded = { key: string; list: EngineVoices | null };

/** The voices of the engine behind ``modelId``; pass "" when there is nothing to ask. */
export function useEngineVoices(modelId: string): {
  list: EngineVoices | null;
  failed: boolean;
  retry: () => void;
} {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = `${modelId}#${attempt}`;

  useEffect(() => {
    if (!modelId) {
      return;
    }
    let cancelled = false;
    const finish = (list: EngineVoices | null) => {
      if (!cancelled) {
        setLoaded({ key, list });
      }
    };
    fetchEngineVoices(modelId).then(finish, () => finish(null));
    return () => {
      cancelled = true;
    };
  }, [key, modelId]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  // An answer for another model or an earlier attempt says nothing about this one.
  const current = modelId && loaded?.key === key ? loaded : null;
  return { list: current?.list ?? null, failed: current !== null && current.list === null, retry };
}
