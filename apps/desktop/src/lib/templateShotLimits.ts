export const DEFAULT_MIN_SHOTS = 6;
export const DEFAULT_MAX_SHOTS = 16;
export const HARD_MAX_SHOTS = 64;

export interface TemplateShotLimits {
  minShots: number;
  maxShots: number;
  fixed: boolean;
}

type SchemaInputLike = {
  type?: string;
  semantic?: string;
  min_items?: number;
  max_items?: number;
};

type TemplateOrSchemaLike = {
  engine?: string;
  cameraMode?: string;
  config?: { cameraMode?: string };
  production?: { config?: { cameraMode?: string } };
  inputs?: Record<string, SchemaInputLike> | unknown;
  schema?: {
    [key: string]: unknown;
    inputs?: Record<string, SchemaInputLike> | unknown;
  } | null;
};

export function resolveTemplateShotLimits(
  templateOrSchema?: TemplateOrSchemaLike | null,
): TemplateShotLimits {
  if (!templateOrSchema) {
    return {
      minShots: DEFAULT_MIN_SHOTS,
      maxShots: DEFAULT_MAX_SHOTS,
      fixed: false,
    };
  }

  const cameraMode =
    templateOrSchema.cameraMode ||
    templateOrSchema.config?.cameraMode ||
    templateOrSchema.production?.config?.cameraMode;
  if (cameraMode === "spatial") {
    return {
      minShots: DEFAULT_MIN_SHOTS,
      maxShots: DEFAULT_MIN_SHOTS,
      fixed: true,
    };
  }

  if (templateOrSchema.engine && templateOrSchema.engine !== "framecraft") {
    return {
      minShots: DEFAULT_MIN_SHOTS,
      maxShots: DEFAULT_MIN_SHOTS,
      fixed: true,
    };
  }

  const schema =
    templateOrSchema.schema ??
    (templateOrSchema.inputs ? { inputs: templateOrSchema.inputs } : null);
  if (!schema || typeof schema !== "object") {
    return {
      minShots: DEFAULT_MIN_SHOTS,
      maxShots: DEFAULT_MAX_SHOTS,
      fixed: false,
    };
  }

  const entries = Object.values(schema.inputs || {});
  const spec =
    entries.find(
      (item) =>
        item?.semantic === "realestate.vr_shots" ||
        item?.semantic === "media.body_clips",
    ) ??
    entries.find(
      (item) =>
        item?.type === "panorama_list" || item?.type === "media_list",
    );

  if (!spec) {
    return {
      minShots: DEFAULT_MIN_SHOTS,
      maxShots: DEFAULT_MAX_SHOTS,
      fixed: false,
    };
  }

  const rawMax =
    typeof spec.max_items === "number" &&
    Number.isInteger(spec.max_items) &&
    spec.max_items >= 1
      ? Math.min(HARD_MAX_SHOTS, spec.max_items)
      : DEFAULT_MAX_SHOTS;

  const rawMin =
    typeof spec.min_items === "number" &&
    Number.isInteger(spec.min_items) &&
    spec.min_items >= 1
      ? Math.min(rawMax, spec.min_items)
      : undefined;

  const minShots =
    rawMin !== undefined && (rawMin > 1 || rawMax < DEFAULT_MIN_SHOTS)
      ? rawMin
      : Math.min(DEFAULT_MIN_SHOTS, rawMax);

  return {
    minShots,
    maxShots: rawMax,
    fixed: minShots === rawMax,
  };
}
