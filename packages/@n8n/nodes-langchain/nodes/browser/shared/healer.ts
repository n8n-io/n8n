import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { BrowserScriptHealer, BrowserScriptStep } from 'n8n-workflow';

/** Keeps a large page within the model's context. The start of the tree holds most controls. */
const MAX_SNAPSHOT_CHARS = 40_000;

const SYSTEM_PROMPT = [
	'You repair one step of a browser script.',
	'The element that the step acts on is not on the page any more. The page probably changed.',
	'Find the element on the current page that does what the step is for.',
	'Answer with only the ref of that element, for example: e12',
	'If no element on the page does what the step is for, answer: none',
	'Do not pick an element only because its name is similar. It must do what the step is for.',
].join('\n');

export function buildHealPrompt(step: BrowserScriptStep, snapshot: string): string {
	const oldTarget = step.target ? `${step.target.role} "${step.target.name}"` : 'none';
	return [
		`What the step is for: ${step.intent || '(not given)'}`,
		`Action: ${step.action}`,
		`Element it used before: ${oldTarget}`,
		'',
		'Current page (accessibility tree):',
		snapshot.slice(0, MAX_SNAPSHOT_CHARS),
	].join('\n');
}

/** Returns the first ref in the answer, or `undefined` for "none" or an answer without a ref. */
export function parseHealAnswer(answer: string): string | undefined {
	return /\b(e\d+)\b/.exec(answer)?.[1];
}

/** One model call per step that needs healing. The runner checks that the ref is on the page. */
export function createHealer(model: BaseChatModel): BrowserScriptHealer {
	return async ({ step, snapshot }) => {
		const response = await model.invoke([
			{ role: 'system', content: SYSTEM_PROMPT },
			{ role: 'user', content: buildHealPrompt(step, snapshot) },
		]);
		return parseHealAnswer(response.text);
	};
}
