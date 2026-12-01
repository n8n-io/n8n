/**
 * A browser script is a list of recorded browser steps that replays without a model.
 * Each step keeps the intent it was recorded with, so a failed step can be
 * found again on a changed page.
 */

export type BrowserScriptAction = 'navigate' | 'click' | 'type' | 'select' | 'press';

/** An element, found by its ARIA role and accessible name. */
export interface BrowserScriptTarget {
	role: string;
	name: string;
}

/** What the page must show after a step. Every field that is set must match. */
export interface BrowserScriptExpectation {
	urlIncludes?: string;
	textVisible?: string;
}

export interface BrowserScriptStep {
	/** What the step is for, in plain words. Used to find the element again when the target changes. */
	intent: string;
	action: BrowserScriptAction;
	/** Required for `click`, `type` and `select`. */
	target?: BrowserScriptTarget;
	/** The URL for `navigate`, the text for `type`, the option for `select`, the keys for `press`. */
	value?: string;
	expect?: BrowserScriptExpectation;
}

/** `healed` means the target was not found, and a model found the element again from the intent. */
export type BrowserScriptStepStatus = 'succeeded' | 'healed' | 'failed' | 'notRun';

export interface BrowserScriptStepResult {
	index: number;
	intent: string;
	status: BrowserScriptStepStatus;
	error?: string;
	/** For a healed step: the element that matched the intent. Apply it to the step to stop healing it. */
	healedTarget?: BrowserScriptTarget;
}

export interface BrowserScriptHealRequest {
	step: BrowserScriptStep;
	/** An accessibility snapshot of the page, with `[ref=...]` on each element. */
	snapshot: string;
}

/** Returns the ref of the element that matches the step's intent, or `undefined` when none does. */
export type BrowserScriptHealer = (
	request: BrowserScriptHealRequest,
) => Promise<string | undefined>;

export interface BrowserScriptRunOptions {
	/** Without a healer, a step whose target is not found fails. */
	heal?: BrowserScriptHealer;
}

export interface BrowserScriptRunResult {
	status: 'succeeded' | 'failed';
	steps: BrowserScriptStepResult[];
	/** The page URL after the last step that ran. */
	url?: string;
}
