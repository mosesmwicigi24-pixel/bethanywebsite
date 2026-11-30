import type { Measurement, MeasurementProfile } from "./products";

/** A legacy empty template is not a configured made-to-order sheet. An
 * explicitly selected profile, however, can intentionally contain no fields. */
export function customMeasurementState(
  template: Measurement[],
  choices: MeasurementProfile[],
  profile: MeasurementProfile | null,
  version: string | undefined,
  values: Record<string, string>,
) {
  const missing = template.filter((field) => field.required && !values[field.name]?.trim()).map((field) => field.name);
  const unavailable = choices.length === 0 && template.length === 0;
  const selectionValid = choices.length === 0 || (!!profile && choices.includes(profile) && !!version);
  return { missing, unavailable, valid: !unavailable && selectionValid && missing.length === 0 };
}
