import { z } from 'zod';

/**
 * A json-render spec the way an agent emits it: a flat element map, where
 * `root` names the entry element and every element lists its `children` by id.
 * This only checks the envelope. `@json-render/chat` validates the props of
 * each component on the backend.
 */
export const jsonRenderSpecSchema = z
	.object({
		root: z.string().min(1),
		elements: z.record(
			z
				.object({
					type: z.string().min(1),
					props: z.record(z.unknown()).default({}),
					children: z.array(z.string()).default([]),
				})
				.passthrough(),
		),
	})
	.describe(
		'json-render spec: { root: "card", elements: { card: { type: "Card", props: { title }, children: [ids] }, ... } }. The root element must be a Card.',
	);

export type JsonRenderSpec = z.infer<typeof jsonRenderSpecSchema>;
