export function needsFloorplan(schema?: { inputs?: Record<string, { type?: string; optional?: boolean; default?: unknown }> } | null): boolean;
export function standardTourKey(key?: string): string | undefined;
export function publishedStandardTour<T extends { key?: string; templateKey?: string }>(key: string, packages: T[]): T | undefined;
