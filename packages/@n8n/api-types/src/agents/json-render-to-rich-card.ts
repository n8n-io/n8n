import { z } from 'zod';

import type { JsonRenderSpec } from './json-render-spec.schema';
import { richCardSchema } from './rich-card.schema';
import type { RichCard, RichCardComponent } from './rich-card.schema';

export type JsonRenderToRichCardResult =
	| { ok: true; card: RichCard }
	| { ok: false; issues: string[] };

const textProps = z.object({ content: z.string() });
const fieldProps = z.object({ label: z.string(), value: z.string() });
const tableProps = z.object({ headers: z.array(z.string()), rows: z.array(z.array(z.string())) });
const imageProps = z.object({ url: z.string(), alt: z.string().optional() });
const buttonProps = z.object({
	id: z.string(),
	label: z.string(),
	style: z.enum(['primary', 'danger', 'default']).optional(),
	value: z.string().optional(),
});
const linkButtonProps = z.object({ label: z.string(), url: z.string() });
const cardProps = z.object({
	title: z.string().optional(),
	subtitle: z.string().optional(),
	imageUrl: z.string().optional(),
});

/**
 * Converts a json-render spec to the rich-card contract, so a channel that
 * renders rich cards (n8n Chat) can show it. The components that the contract
 * cannot express, such as `Chart`, come back as issues. The caller then falls
 * back to the message text.
 */
export function jsonRenderSpecToRichCard(spec: JsonRenderSpec): JsonRenderToRichCardResult {
	const issues: string[] = [];
	const root = spec.elements[spec.root];

	if (!root) return { ok: false, issues: [`Root element "${spec.root}" does not exist.`] };
	if (root.type !== 'Card') {
		return { ok: false, issues: [`Root element "${spec.root}" must be a Card.`] };
	}

	const parseProps = <T extends z.ZodTypeAny>(
		id: string,
		type: string,
		schema: T,
		props: unknown,
	): z.infer<T> | undefined => {
		const parsed = schema.safeParse(props);
		if (parsed.success) return parsed.data;
		issues.push(`${type} "${id}": ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
		return undefined;
	};

	const convert = (id: string, depth: number): RichCardComponent[] => {
		const element = spec.elements[id];
		if (!element) {
			issues.push(`Element "${id}" does not exist.`);
			return [];
		}
		if (depth > 8) {
			issues.push(`Element "${id}" is nested too deep.`);
			return [];
		}

		switch (element.type) {
			case 'Text': {
				const props = parseProps(id, 'Text', textProps, element.props);
				return props ? [{ type: 'section', text: props.content }] : [];
			}
			case 'Section':
				return element.children.flatMap((childId) => convert(childId, depth + 1));
			case 'Fields': {
				const fields = element.children.flatMap((childId) => {
					const field = spec.elements[childId];
					if (field?.type !== 'Field') {
						issues.push(`Fields "${id}" can only hold Field elements.`);
						return [];
					}
					const props = parseProps(childId, 'Field', fieldProps, field.props);
					return props ? [props] : [];
				});
				return fields.length > 0 ? [{ type: 'fields', fields }] : [];
			}
			case 'Table': {
				const props = parseProps(id, 'Table', tableProps, element.props);
				if (!props) return [];
				if (props.headers.length === 0 || props.rows.length === 0) {
					issues.push(`Table "${id}" needs headers and rows.`);
					return [];
				}
				if (props.rows.some((row) => row.length !== props.headers.length)) {
					issues.push(`Table "${id}": every row needs one cell for each header.`);
					return [];
				}
				return [{ type: 'table', headers: props.headers, rows: props.rows }];
			}
			case 'Divider':
				return [{ type: 'divider' }];
			case 'Image': {
				const props = parseProps(id, 'Image', imageProps, element.props);
				return props ? [{ type: 'image', url: props.url, alt: props.alt }] : [];
			}
			case 'Actions':
				return element.children.flatMap((childId): RichCardComponent[] => {
					const action = spec.elements[childId];
					if (action?.type === 'Button') {
						const props = parseProps(childId, 'Button', buttonProps, action.props);
						return props
							? [
									{
										type: 'button',
										label: props.label,
										value: props.value ?? props.id,
										style: props.style,
									},
								]
							: [];
					}
					if (action?.type === 'LinkButton') {
						const props = parseProps(childId, 'LinkButton', linkButtonProps, action.props);
						return props ? [{ type: 'section', text: `[${props.label}](${props.url})` }] : [];
					}
					issues.push(`Actions "${id}" can only hold Button or LinkButton elements.`);
					return [];
				});
			default:
				issues.push(`${element.type} "${id}" is not supported in this channel.`);
				return [];
		}
	};

	if (root.children.length === 0) {
		return {
			ok: false,
			issues: [
				`Card "${spec.root}" has no children. Add each child element to spec.elements and list its id in the children array of the Card.`,
			],
		};
	}

	const cardInfo = parseProps(spec.root, 'Card', cardProps, root.props);
	const components: RichCardComponent[] = [
		...(cardInfo?.imageUrl ? [{ type: 'image' as const, url: cardInfo.imageUrl }] : []),
		...root.children.flatMap((childId) => convert(childId, 1)),
	];

	if (issues.length > 0) return { ok: false, issues };

	const card = richCardSchema.safeParse({
		title: cardInfo?.title,
		message: cardInfo?.subtitle,
		components,
	});
	if (!card.success) {
		return { ok: false, issues: card.error.issues.map((issue) => issue.message) };
	}
	return { ok: true, card: card.data };
}
