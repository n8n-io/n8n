import { Tool } from '@n8n/agents';
import { richCardSchema } from '@n8n/api-types';
import { z } from 'zod';

export const renderCardInputSchema = richCardSchema;

export const renderCardOutputSchema = z.object({
	ok: z.literal(true),
	card: richCardSchema,
});

type RenderCardInput = z.infer<typeof renderCardInputSchema>;
type RenderCardOutput = z.infer<typeof renderCardOutputSchema>;

const DESCRIPTION =
	'Render a structured rich UI card directly in the chat reply instead of writing a long wall of text. ' +
	'Ideal after building or updating an agent, workflow, or multi-part setup. ' +
	'Supports compact tables (2-3 columns, up to 5 rows, short phrases — a few words, not sentences — per cell; optional status badge cells `{ badge, tone }`), warning/info callouts, key-value fields, sections, dividers, images, and quick-action buttons (keep button labels concise, 2-4 words; clicking a button sends its label as the user’s next message). ' +
	'This tool does not pause the turn — after calling it, write at most one short sentence and do not repeat what the card already shows.';

export function createRenderCardTool() {
	return new Tool('render_card')
		.description(DESCRIPTION)
		.input(renderCardInputSchema)
		.output(renderCardOutputSchema)
		.handler(async (card: RenderCardInput): Promise<RenderCardOutput> => {
			return { ok: true, card };
		})
		.build();
}
