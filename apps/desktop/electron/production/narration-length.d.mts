export function narrationLength(
  segment: { kind?: string; text: string },
  language?: string,
): { count: number; valid: boolean } | null;
