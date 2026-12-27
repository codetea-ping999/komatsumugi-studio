/** Reads the `model3d` block the 3D generator stores on a job/asset (see core/schemas/model3d.py). */
export type Model3DFacts = {
  format: string;
  vertexCount: number;
  triangleCount: number;
  materialCount: number;
  textureCount: number;
  dimensions: [number, number, number] | null;
  valid: boolean;
  errors: string[];
  warnings: string[];
};

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function readModel3DFacts(
  metadata: Record<string, unknown> | null | undefined,
): Model3DFacts | null {
  const block = metadata?.model3d;
  if (!block || typeof block !== "object") {
    return null;
  }
  const record = block as Record<string, unknown>;
  const rawDimensions = record.dimensions;
  const dimensions =
    Array.isArray(rawDimensions) &&
    rawDimensions.length === 3 &&
    rawDimensions.every((value) => typeof value === "number" && Number.isFinite(value))
      ? (rawDimensions as [number, number, number])
      : null;
  const validation =
    record.validation && typeof record.validation === "object"
      ? (record.validation as Record<string, unknown>)
      : {};
  return {
    format: typeof record.format === "string" ? record.format : "glb",
    vertexCount: asCount(record.vertex_count),
    triangleCount: asCount(record.triangle_count),
    materialCount: asCount(record.material_count),
    textureCount: asCount(record.texture_count),
    dimensions,
    valid: validation.valid === true,
    errors: asStrings(validation.errors),
    warnings: asStrings(validation.warnings),
  };
}

export type Model3DCompanion = { role: "lod1" | "lod2" | "collision"; path: string; triangleCount: number };

/** Extra shapes stored next to a lightened model, with paths beside `outputPath`. */
export function readCompanions(
  metadata: Record<string, unknown> | null | undefined,
  outputPath: string | null,
): Model3DCompanion[] {
  const items = metadata?.companions;
  if (!Array.isArray(items) || !outputPath) {
    return [];
  }
  const folder = outputPath.replace(/[^/\\]*$/, "");
  return items.flatMap((item: Record<string, unknown> | null) =>
    item && typeof item.file === "string" && (item.role === "lod1" || item.role === "lod2" || item.role === "collision")
      ? [{ role: item.role, path: folder + item.file, triangleCount: asCount(item.triangle_count) }]
      : [],
  );
}

/** "1.00 × 0.28 × 1.00 m" (width × height × depth; glTF is Y-up). */
export function formatDimensions(dimensions: [number, number, number] | null): string {
  if (!dimensions) {
    return "—";
  }
  return `${dimensions.map((value) => value.toFixed(2)).join(" × ")} m`;
}
