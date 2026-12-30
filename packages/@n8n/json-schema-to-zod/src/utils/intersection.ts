import * as z from 'zod';

const isUnmergable = (error: unknown): boolean =>
	error instanceof Error && error.message.startsWith('Unmergable intersection');

/** A zod 4 intersection that reports values it cannot merge as an issue, like zod 3, and does not throw. */
const MergeCheckedIntersection = z.core.$constructor<z.ZodIntersection>(
	'JsonSchemaToZodIntersection',
	(inst, def) => {
		z.ZodIntersection.init(inst, def);
		const parse = inst._zod.parse;

		const withMergeIssue = (payload: z.core.ParsePayload, error: unknown): z.core.ParsePayload => {
			if (!isUnmergable(error)) throw error;
			payload.issues.push({
				code: 'custom',
				message: 'Intersection results could not be merged',
				input: payload.value,
				inst,
			});
			return payload;
		};

		inst._zod.parse = (payload, ctx): z.core.ParsePayload | Promise<z.core.ParsePayload> => {
			try {
				const result = parse(payload, ctx);
				return result instanceof Promise
					? result.catch((error: unknown) => withMergeIssue(payload, error))
					: result;
			} catch (error) {
				return withMergeIssue(payload, error);
			}
		};
	},
);

export const intersection = (left: z.ZodType, right: z.ZodType): z.ZodIntersection =>
	new MergeCheckedIntersection({ type: 'intersection', left, right });
