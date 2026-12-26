import { useCallback, useState } from "react";

const PREFIX = "creative-ai-studio.text.";

/**
 * `useState` for something the person is typing, kept until the tab closes so
 * that switching screens (which unmounts the panel) or reloading keeps it.
 */
export function useStoredText(key: string): [string, (value: string) => void] {
  const storageKey = PREFIX + key;
  const [value, setValue] = useState(() => {
    try {
      return window.sessionStorage.getItem(storageKey) ?? "";
    } catch {
      return "";
    }
  });
  const update = useCallback(
    (next: string) => {
      setValue(next);
      try {
        if (next) {
          window.sessionStorage.setItem(storageKey, next);
        } else {
          window.sessionStorage.removeItem(storageKey);
        }
      } catch {
        // Without storage the text lives as long as the panel does.
      }
    },
    [storageKey],
  );
  return [value, update];
}
