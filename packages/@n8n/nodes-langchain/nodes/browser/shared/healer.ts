import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type {
	BrowserScriptHealAnswer,
	BrowserScriptHealer,
	BrowserScriptHealRequest,
	BrowserScriptTarget,
} from 'n8n-workflow';

/** Keeps a large page within the model's context. The start of the tree holds most controls. */
const MAX_SNAPSHOT_CHARS = 40_000;

const SYSTEM_PROMPT = [
	'You repair one step of a browser script.',
	'The element that the step acts on is not on the page any more, or it is not where it was. The page probably changed.',
	'Find the element that replaces the element it used before: the same control, maybe renamed, restyled or moved.',
	'Use what the step is for to choose between candidates. The step does one thing. Do not jump ahead to a later step of the task.',
	'Answer with one line in one of these forms:',
	'target e12 - this element replaces the element it used before.',
	'reveal e12 - the replacement element is hidden inside a closed menu, dropdown, accordion or tab, and a click on this control shows it.',
	'none - no element on the page does what the step is for.',
	'Copy the ref exactly as the page writes it after "ref=". A ref can have a prefix, such as f2e12.',
	'Use reveal only for a control that opens or shows content: a menu button, a dropdown, an accordion or a tab.',
	'Never use reveal for a control that changes data, such as Save, Send, Delete or Submit.',
	'Do not pick an element only because its name is similar. It must do what the step is for.',
].join('\n');

function describe(target: BrowserScriptTarget): string {
	return target.name ? `${target.role} "${target.name}"` : target.role;
}

export function buildHealPrompt({
	step,
	snapshot,
	revealed = [],
	canReveal = false,
}: BrowserScriptHealRequest): string {
	const oldTarget = step.target ? `${step.target.role} "${step.target.name}"` : 'none';
	const lines = [
		`What the step is for: ${step.intent || '(not given)'}`,
		`Action: ${step.action}`,
		`Element it used before: ${oldTarget}`,
	];
	if (revealed.length > 0) {
		lines.push(
			'Clicks already made to show the element:',
			...revealed.map((target, index) => `${index + 1}. ${describe(target)}`),
		);
	}
	if (!canReveal) {
		lines.push('You can not ask for more clicks. Answer with target or none.');
	}
	lines.push('', 'Current page (accessibility tree):', snapshot.slice(0, MAX_SNAPSHOT_CHARS));
	return lines.join('\n');
}

/** A snapshot ref. Snapshots after a navigation, and snapshots of frames, prefix it, as in `f2e12`. */
const REF = '(?:f\\d+)?e\\d+';

/**
 * Reads the first "target eN" or "reveal eN" in the answer. A bare ref counts as a target, as
 * in the older answer format. `undefined` for "none", for an answer without a ref, and for a
 * reveal when no more reveals are allowed.
 */
export function parseHealAnswer(
	answer: string,
	canReveal: boolean,
): BrowserScriptHealAnswer | undefined {
	const keyed = new RegExp(`\\b(target|reveal)\\b\\W{0,3}(${REF})\\b`, 'i').exec(answer);
	if (keyed) {
		const kind = keyed[1].toLowerCase() === 'reveal' ? 'reveal' : 'target';
		if (kind === 'reveal' && !canReveal) return undefined;
		return { kind, ref: keyed[2] };
	}
	if (/\bnone\b/i.test(answer)) return undefined;
	const ref = new RegExp(`\\b(${REF})\\b`).exec(answer)?.[1];
	return ref ? { kind: 'target', ref } : undefined;
}

/** One model call for each turn of a repair. The runner checks the ref and makes the clicks. */
export function createHealer(model: BaseChatModel): BrowserScriptHealer {
	return async (request) => {
		const response = await model.invoke([
			{ role: 'system', content: SYSTEM_PROMPT },
			{ role: 'user', content: buildHealPrompt(request) },
		]);
		const answer = parseHealAnswer(response.text, request.canReveal === true);
		return answer && { ...answer, ref: refOnPage(request.snapshot, answer.ref) };
	};
}

/**
 * The model can drop a ref's prefix and answer `e54` for `f2e54`. When the page has no such ref
 * but exactly one ref ends with it, that ref is the one the model meant.
 */
export function refOnPage(snapshot: string, ref: string): string {
	if (snapshot.includes(`[ref=${ref}]`) || !/^e\d+$/.test(ref)) return ref;
	const prefixed = [...snapshot.matchAll(new RegExp(`\\[ref=(f\\d+${ref})\\]`, 'g'))].map(
		(match) => match[1],
	);
	return new Set(prefixed).size === 1 ? prefixed[0] : ref;
}
