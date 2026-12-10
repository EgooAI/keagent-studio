import { useSyncExternalStore } from "react";

export const EXPERIMENTAL_STORAGE_KEY = "keagent.experimental.features.v1";

export interface ExperimentalFeatures {
  enableLeads: boolean;
  enableDouyin: boolean;
}

const DEFAULT_FEATURES: ExperimentalFeatures = {
  enableLeads: false,
  enableDouyin: false,
};

let cachedRaw: string | null | undefined;
let cachedSnapshot: ExperimentalFeatures = DEFAULT_FEATURES;
const listeners = new Set<() => void>();

function readRaw(): string | null {
  try {
    return localStorage.getItem(EXPERIMENTAL_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getExperimentalFeatures(): ExperimentalFeatures {
  const raw = readRaw();
  if (raw === cachedRaw) return cachedSnapshot;
  cachedRaw = raw;
  if (!raw) {
    cachedSnapshot = DEFAULT_FEATURES;
    return cachedSnapshot;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ExperimentalFeatures>;
    cachedSnapshot = {
      enableLeads: parsed.enableLeads === true,
      enableDouyin: parsed.enableDouyin === true,
    };
  } catch {
    cachedSnapshot = DEFAULT_FEATURES;
  }
  return cachedSnapshot;
}

export function setExperimentalFeatures(
  patch: Partial<ExperimentalFeatures>,
): ExperimentalFeatures {
  const next: ExperimentalFeatures = {
    ...getExperimentalFeatures(),
    ...patch,
  };
  const raw = JSON.stringify(next);
  localStorage.setItem(EXPERIMENTAL_STORAGE_KEY, raw);
  cachedRaw = raw;
  cachedSnapshot = next;
  listeners.forEach((fn) => fn());
  return next;
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === EXPERIMENTAL_STORAGE_KEY || event.key === null) {
      listener();
    }
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useExperimentalFeatures() {
  const features = useSyncExternalStore(
    subscribe,
    getExperimentalFeatures,
    () => DEFAULT_FEATURES,
  );
  return {
    ...features,
    update: setExperimentalFeatures,
  };
}
