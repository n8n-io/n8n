/**
 * Usage that is not tokens, billed per unit. The names match the unit names of the model
 * catalog, so the parsers, the stored records and the prices use one set of names.
 */
export const LLM_USAGE_UNITS = ['webSearchCall', 'fileSearchCall', 'codeExecutionCall'] as const;

export type LlmUsageUnit = (typeof LLM_USAGE_UNITS)[number];

/** A quantity for each unit that a call used. Quantities can be fractions, for example seconds. */
export type LlmUsageUnits = Partial<Record<LlmUsageUnit, number>>;
