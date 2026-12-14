/**
 * HiddenPieceIdsValidator — warns when an authored catalog id identifies a piece whose
 * properties are hidden.
 *
 * An authored id is the same in every session and visible to every player who can see the piece,
 * so it identifies the piece even while a property is hidden. Only catalog-sourced properties
 * count: runtime properties start at the same default on every piece and cannot tell them apart.
 * "Referenced" comes from collectReferences (references.ts) and errs towards referenced.
 */

import type { ModularGameSpec } from "#gamedef/index.js";
import { ValidationCode, type SpecValidator, type ValidationError } from "../types.js";
import { collectReferences } from "../references.js";

export class HiddenPieceIdsValidator implements SpecValidator {
  readonly name = "HiddenPieceIds";

  validate(spec: ModularGameSpec): ValidationError[] {
    const entries = spec.catalog?.entries ?? [];
    if (!entries.some((e) => e.id !== undefined)) return [];

    const refs = collectReferences(spec);
    const hiddenProperty = new Map<string, string>();
    for (const type of spec.gamepieceTypes?.types ?? []) {
      const hidden = type.properties?.find((p) => (p.source ?? "catalog") === "catalog" && p.visibility !== "always");
      if (hidden) hiddenProperty.set(type.id, hidden.id);
    }

    const warnings: ValidationError[] = [];
    entries.forEach((entry, i) => {
      const property = hiddenProperty.get(entry.typeId);
      if (entry.id === undefined || property === undefined) return;
      const lead = `id \`${entry.id}\` lets every player who can see this piece identify it, although \`${property}\` is hidden.`;
      const advice = refs.pieces.has(entry.id)
        ? "Keep it only if players may know which piece this is."
        : "Nothing references it; remove it.";
      warnings.push({
        path: `catalog.entries[${i}]`,
        message: `${lead} ${advice}`,
        code: ValidationCode.IdIdentifiesHiddenPiece,
        severity: "warning",
      });
    });
    return warnings;
  }
}
