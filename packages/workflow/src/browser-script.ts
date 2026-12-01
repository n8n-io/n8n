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

export type BrowserScriptStepStatus = 'succeeded' | 'failed' | 'notRun';

export interface BrowserScriptStepResult {
	index: number;
	intent: string;
	status: BrowserScriptStepStatus;
	error?: string;
}

export interface BrowserScriptRunResult {
	status: 'succeeded' | 'failed';
	steps: BrowserScriptStepResult[];
	/** The page URL after the last step that ran. */
	url?: string;
}
