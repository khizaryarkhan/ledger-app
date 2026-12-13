"use client";

import { useCallback, useEffect, useState } from "react";
import { defaultSettings, reconcileSettings, type SettingsSchema, type TableSettings } from "@/lib/table-settings";

/**
 * A list's table settings, remembered per browser under `storeKey`.
 *
 * Read after mount rather than during the first render, so the server and the
 * browser agree on the first paint (a stored value would otherwise differ from
 * what the server rendered). A stored value is validated against the schema on
 * the way in; a failed read or write (private mode, quota) is harmless — the
 * settings just don't persist.
 */
export function useTableSettings(storeKey: string, schema: SettingsSchema) {
  const [settings, setSettings] = useState<TableSettings>(() => defaultSettings(schema));

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (raw) setSettings(reconcileSettings(schema, JSON.parse(raw)));
    } catch { /* unreadable value: keep the defaults */ }
  }, [storeKey, schema]);

  const update = useCallback((next: TableSettings) => {
    setSettings(next);
    try { localStorage.setItem(storeKey, JSON.stringify(next)); } catch { /* not persisted */ }
  }, [storeKey]);

  const reset = useCallback(() => {
    setSettings(defaultSettings(schema));
    try { localStorage.removeItem(storeKey); } catch { /* nothing to clear */ }
  }, [storeKey, schema]);

  return { settings, update, reset };
}
