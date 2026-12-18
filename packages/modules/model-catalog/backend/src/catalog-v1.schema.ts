import { z } from 'zod';

// The reader side of the published v1 catalog contract. Readers accept fields that they do not
// know, so a new optional field never breaks an instance.

/** A price in USD. `0` means free. A missing price means unknown. */
const price = z.number().nonnegative();

/** Zod 4 `.int()` accepts only safe integers. */
const positiveSafeInt = z.number().int().positive();

const id = z.string().min(1);

/** `true` when `YYYY-MM-DD` names a day that exists. `Date.parse` moves 2024-02-31 to March. */
function isCalendarDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
	if (!match) return false;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
	);
}

/** `YYYY-MM-DD`, or an ISO 8601 UTC time that ends in `Z`. The date must exist. */
const lifecycleDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?Z)?$/, {
		message: 'Expected YYYY-MM-DD or an ISO 8601 UTC time ending in Z',
	})
	.refine((value) => isCalendarDate(value) && !Number.isNaN(Date.parse(value)), {
		message: 'Expected a date that exists',
	});

/** `YYYY-MM-DD`, or `YYYY-MM` when only the month is known. The date must exist. */
const releaseDate = z
	.string()
	.regex(/^\d{4}-\d{2}(-\d{2})?$/, { message: 'Expected YYYY-MM-DD or YYYY-MM' })
	.refine((value) => isCalendarDate(value.length === 7 ? `${value}-01` : value), {
		message: 'Expected a date that exists',
	});

const tokenRates = z.object({
	input: price.optional(),
	output: price.optional(),
	cache: z.object({ read: price.optional(), write: price.optional() }).optional(),
});

/** Prices in USD per 1M tokens, unless a field says otherwise. */
const pricingSchema = z.object({
	input: price.optional(),
	output: price.optional(),
	cache: z
		.object({
			read: price.optional(),
			write: price.optional(),
			writeLongTtl: price.optional(),
		})
		.optional(),
	media: z
		.object({
			imageInput: price.optional(),
			imageOutput: price.optional(),
			audioInput: price.optional(),
			audioOutput: price.optional(),
		})
		.optional(),
	reasoningOutput: price.optional(),
	contextTiers: z.array(tokenRates.extend({ aboveInputTokens: positiveSafeInt })).optional(),
	serviceTiers: z
		.object({
			batch: tokenRates.optional(),
			priority: tokenRates.optional(),
			flex: tokenRates.optional(),
		})
		.optional(),
	units: z
		.array(
			z.object({
				// A string, not an enum: a new unit is a compatible addition for readers.
				unit: id,
				price,
				dimensions: z
					.object({
						size: z.string().optional(),
						resolution: z.string().optional(),
						quality: z.string().optional(),
					})
					.optional(),
			}),
		)
		.optional(),
});

const modalities = z.object({
	text: z.boolean().optional(),
	image: z.boolean().optional(),
	audio: z.boolean().optional(),
	video: z.boolean().optional(),
});

const audioVideo = z.object({ audio: z.boolean().optional(), video: z.boolean().optional() });

/** What a model can do. A missing field is unknown, `false` is confirmed unsupported. */
const capabilitiesSchema = z.object({
	inputModalities: modalities.optional(),
	outputModalities: modalities.optional(),
	fileInput: z
		.object({
			supported: z.boolean().optional(),
			mimeTypes: z.record(z.string(), z.boolean()).optional(),
		})
		.optional(),
	toolCalling: z
		.object({
			supported: z.boolean().optional(),
			parallelCalls: z.boolean().optional(),
			requiredToolChoice: z.boolean().optional(),
			forcedToolChoice: z.boolean().optional(),
			strictArguments: z.boolean().optional(),
		})
		.optional(),
	providerTools: z
		.object({
			webSearch: z.boolean().optional(),
			fileSearch: z.boolean().optional(),
			codeExecution: z.boolean().optional(),
			imageGeneration: z.boolean().optional(),
		})
		.optional(),
	/** The model can drive a computer-use tool. The caller runs the actions. */
	computerUse: z.boolean().optional(),
	reasoning: z
		.object({
			supported: z.boolean().optional(),
			modes: z.array(z.string()).optional(),
			canDisable: z.boolean().optional(),
			effortLevels: z.array(z.string()).optional(),
			supportsTokenBudget: z.boolean().optional(),
		})
		.optional(),
	streaming: z.boolean().optional(),
	realtime: z.object({ input: audioVideo.optional(), output: audioVideo.optional() }).optional(),
});

const capabilityVariantSchema = z.object({
	// Unknown condition keys are kept: the contract says that a reader must not apply a variant
	// with a condition that it does not know. Stripping the key would make the variant apply.
	when: z
		.object({ endpoint: z.string().optional(), reasoningMode: z.string().optional() })
		.loose()
		.refine((when) => Object.keys(when).length > 0, {
			message: 'A variant needs at least one condition',
		}),
	capabilities: capabilitiesSchema,
});

/**
 * A string, not an enum: a status that this reader does not know becomes `undefined` (unknown),
 * so a new status value does not reject the catalog. A value that is not a string still fails.
 */
const status = z.union([
	z.enum(['active', 'deprecated', 'retired']),
	z.string().transform(() => undefined),
]);

/** One model on one host. Every field is optional: unknown values are left out. */
const modelSchema = z.object({
	name: z.string().optional(),
	capabilities: capabilitiesSchema.optional(),
	capabilityVariants: z.array(capabilityVariantSchema).optional(),
	contextWindowTokens: positiveSafeInt.optional(),
	pricing: pricingSchema.optional(),
	releaseDate: releaseDate.optional(),
	status: status.optional(),
	deprecationDate: lifecycleDate.optional(),
	retirementDate: lifecycleDate.optional(),
});

/**
 * An opaque ID of a published catalog. Do not read order or time from it. The strict format
 * also keeps it safe to put in a URL path.
 */
const revision = z.string().regex(/^[0-9a-f]{16}$/);

/** The small mutable pointer that names the current revision. */
export const pointerV1Schema = z.object({ revision });

/** The published catalog: hosts by ID, each with its models by ID. */
export const catalogV1Schema = z.object({
	schemaVersion: z.literal(1),
	revision,
	notice: z.string().min(1),
	providers: z.record(
		id,
		z.object({ name: z.string().optional(), models: z.record(id, modelSchema) }),
	),
});

type DeepReadonly<T> = T extends Array<infer U>
	? ReadonlyArray<DeepReadonly<U>>
	: T extends object
		? { readonly [K in keyof T]: DeepReadonly<T[K]> }
		: T;

export type CatalogV1 = DeepReadonly<z.infer<typeof catalogV1Schema>>;
export type ModelV1 = DeepReadonly<z.infer<typeof modelSchema>>;
export type CapabilitiesV1 = DeepReadonly<z.infer<typeof capabilitiesSchema>>;
export type PricingV1 = DeepReadonly<z.infer<typeof pricingSchema>>;
