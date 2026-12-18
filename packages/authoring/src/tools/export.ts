import yaml from "js-yaml";
import type { Diagnostic } from "../diagnostics.js";
import { loadProject, type Manifest } from "../project.js";

/** Version of the export document layout. Bump only for a change old readers can't handle. */
export const EXPORT_FORMAT = 1;

/** One file holding a whole project, for uploading to the platform. */
export interface ExportDocument {
  chaincraft: { format: number; id: string; engine: Manifest["engine"] };
  /** The merged spec, as `loadProject` builds it. */
  spec: Record<string, unknown>;
}

/** Outcome of {@link exportProject}. */
export interface ExportResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Present only when `ok`. */
  document?: ExportDocument;
  /** The document as YAML; present only when `ok`. */
  yaml?: string;
}

/**
 * Merges the project at `root` into one export document. Does not validate the spec:
 * the platform does that on upload. Fails only when the project can't be loaded.
 *
 * @throws {ManifestError} If `chaincraft.yaml` is unreadable or invalid.
 */
export function exportProject(root: string): ExportResult {
  const { manifest, spec, diagnostics } = loadProject(root);
  if (diagnostics.some((d) => d.severity === "error")) return { ok: false, diagnostics };
  const document: ExportDocument = {
    chaincraft: { format: EXPORT_FORMAT, id: manifest.id, engine: manifest.engine },
    spec,
  };
  return { ok: true, diagnostics, document, yaml: yaml.dump(document, { noRefs: true, lineWidth: -1 }) };
}
