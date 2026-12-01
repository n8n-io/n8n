import type { McpToolCallResult } from '@n8n/api-types';
import type { BrowserScriptAction, BrowserScriptTarget } from 'n8n-workflow';
import { targetForRef } from 'n8n-workflow';

/** A thread keeps at most this many steps. Older steps are dropped first. */
const MAX_STEPS = 300;

/** A typed value is not kept when the field's name looks like it holds a secret. */
const SENSITIVE_FIELD =
	/pass(word|code|phrase)?|secret|token|api.?key|\bpin\b|otp|one.?time|cvc|cvv|card number/i;

/** One browser action that succeeded in the user's browser, as a step that can replay. */
export interface RecordedBrowserStep {
	/** 1-based, stable for the thread. The model refers to steps by it. */
	index: number;
	action: BrowserScriptAction;
	target?: BrowserScriptTarget;
	value?: string;
	/** The value was not kept because the field looks like it holds a secret. */
	valueRedacted?: boolean;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
	const value = record[key];
	return typeof value === 'string' ? value : undefined;
}

function readRef(args: Record<string, unknown>): string | undefined {
	const element = args.element;
	if (typeof element !== 'object' || element === null || !('ref' in element)) return undefined;
	return typeof element.ref === 'string' ? element.ref : undefined;
}

/**
 * Turns the Assistant's browser tool calls in one thread into replayable steps. An action
 * names its element by a ref, which only means something on the page the model saw, so the
 * recorder resolves the ref to a role and name right away, from the latest snapshot.
 */
export class BrowserStepRecorder {
	private steps: RecordedBrowserStep[] = [];

	private nextIndex = 1;

	/** The latest page the model saw. Refs in the next action resolve against it. */
	private page = '';

	observe(toolName: string, args: Record<string, unknown>, result: McpToolCallResult): void {
		if (result.isError) return;

		const step = this.toStep(toolName, args);
		if (step) this.add(step);

		// After the action: a snapshot in the result describes the page that the next action sees.
		const snapshot = result.structuredContent?.snapshot;
		const isScoped = toolName === 'browser_snapshot' && args.scope !== undefined;
		if (typeof snapshot === 'string' && !isScoped) this.page = snapshot;
	}

	list(): RecordedBrowserStep[] {
		return [...this.steps];
	}

	private toStep(
		toolName: string,
		args: Record<string, unknown>,
	): Omit<RecordedBrowserStep, 'index'> | undefined {
		switch (toolName) {
			case 'browser_navigate':
			case 'browser_tab_open': {
				const url = readString(args, 'url');
				return url ? { action: 'navigate', value: url } : undefined;
			}
			case 'browser_press': {
				const keys = readString(args, 'keys');
				return keys ? { action: 'press', value: keys } : undefined;
			}
			case 'browser_click':
			case 'browser_type':
			case 'browser_select':
				return this.toTargetStep(toolName, args);
			default:
				return undefined;
		}
	}

	private toTargetStep(
		toolName: 'browser_click' | 'browser_type' | 'browser_select',
		args: Record<string, unknown>,
	): Omit<RecordedBrowserStep, 'index'> | undefined {
		const ref = readRef(args);
		const target = ref ? targetForRef(this.page, ref) : undefined;
		// A step must find its element again by role and name. Without a name it can't.
		if (!target?.name) return undefined;

		if (toolName === 'browser_click') return { action: 'click', target };

		if (toolName === 'browser_select') {
			const values = args.values;
			const option = Array.isArray(values) && typeof values[0] === 'string' ? values[0] : '';
			return { action: 'select', target, value: option };
		}

		if (SENSITIVE_FIELD.test(target.name)) {
			return { action: 'type', target, value: '', valueRedacted: true };
		}
		return { action: 'type', target, value: readString(args, 'text') ?? '' };
	}

	private add(step: Omit<RecordedBrowserStep, 'index'>): void {
		this.steps.push({ index: this.nextIndex++, ...step });
		if (this.steps.length > MAX_STEPS) this.steps.shift();
	}
}
