export function narrationLength(
  segment: { kind?: string; text: string },
  language?: string,
  snapshot?: Pick<
    import("@keagent/shared-types").ProductionTemplateSnapshot,
    "schema"
  >,
): { min: number; max: number; count: number; valid: boolean } | null;
