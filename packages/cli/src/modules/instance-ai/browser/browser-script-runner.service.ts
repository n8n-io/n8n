import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type {
	BrowserScriptHealer,
	BrowserScriptRunOptions,
	BrowserScriptRunResult,
	BrowserScriptStep,
	BrowserScriptStepResult,
	BrowserScriptTarget,
} from 'n8n-workflow';

import type { BrowserLocalMcpServer } from './browser-local-mcp-server';
import { InstanceAiBrowserSessionService } from './instance-ai-browser-session.service';

const EXPECT_TIMEOUT_MS = 10_000;

/** How long a step waits for its target to appear before it counts as not found. */
const TARGET_WAIT_MS = 5_000;

type ElementTarget = { selector: string } | { ref: string };

interface ToolCall {
	name: string;
	args: Record<string, unknown>;
}

/** An exact match on role and accessible name, so a step never acts on a near match. */
export function toRoleSelector(target: BrowserScriptTarget): string {
	return `role=${target.role}[name=${JSON.stringify(target.name)}s]`;
}

/** `element` replaces the step's target, for example with a ref that healing found. */
export function toToolCall(step: BrowserScriptStep, element?: ElementTarget): ToolCall {
	element ??= step.target ? { selector: toRoleSelector(step.target) } : undefined;
	const needsTarget = step.action === 'click' || step.action === 'type' || step.action === 'select';
	if (needsTarget && !element) {
		throw new UserError(`A "${step.action}" step needs a target`);
	}

	switch (step.action) {
		case 'navigate':
			return { name: 'browser_navigate', args: { url: step.value ?? '' } };
		case 'click':
			return { name: 'browser_click', args: { element } };
		case 'type':
			// Paste replaces the field's content, so a replay never appends to a value.
			return { name: 'browser_type', args: { element, text: step.value ?? '', mode: 'paste' } };
		case 'select':
			return { name: 'browser_select', args: { element, values: [step.value ?? ''] } };
		case 'press':
			return { name: 'browser_press', args: { keys: step.value ?? '' } };
	}
}

/** Replays browser script steps in the browser that a user connected through the extension. */
@Service()
export class BrowserScriptRunnerService {
	constructor(private readonly browserSessionService: InstanceAiBrowserSessionService) {}

	async run(
		userId: string,
		steps: BrowserScriptStep[],
		options: BrowserScriptRunOptions = {},
	): Promise<BrowserScriptRunResult> {
		const server = this.browserSessionService.findMcpServer(userId);
		if (!server) {
			throw new UserError(
				'Connect your browser to n8n before you run this workflow. Use the n8n Browser Use extension.',
			);
		}

		const results: BrowserScriptStepResult[] = steps.map((step, index) => ({
			index,
			intent: step.intent,
			status: 'notRun',
		}));

		for (const [index, step] of steps.entries()) {
			const outcome = await this.runStep(server, step, options.heal);
			if (outcome.error) {
				results[index] = { ...results[index], status: 'failed', error: outcome.error };
				return { status: 'failed', steps: results, url: await this.currentUrl(server) };
			}
			results[index] = outcome.healedTarget
				? { ...results[index], status: 'healed', healedTarget: outcome.healedTarget }
				: { ...results[index], status: 'succeeded' };
		}

		return { status: 'succeeded', steps: results, url: await this.currentUrl(server) };
	}

	private async runStep(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
		heal: BrowserScriptHealer | undefined,
	): Promise<StepOutcome> {
		let element: ElementTarget | undefined;
		let healedTarget: BrowserScriptTarget | undefined;

		if (step.target && !(await this.isTargetPresent(server, step.target))) {
			const healed = heal ? await this.healTarget(server, step, heal) : undefined;
			if (!healed) {
				return { error: `Could not find ${step.target.role} "${step.target.name}" on the page` };
			}
			element = { ref: healed.ref };
			healedTarget = healed.target;
		}

		const call = toToolCall(step, element);
		const result = await server.callScriptTool(call.name, call.args);
		if (result.isError) {
			return { error: errorText(result.structuredContent, result.content) };
		}

		const expectError = await this.checkExpectation(server, step);
		return expectError ? { error: expectError } : { healedTarget };
	}

	private async isTargetPresent(
		server: BrowserLocalMcpServer,
		target: BrowserScriptTarget,
	): Promise<boolean> {
		const waited = await server.callScriptTool('browser_wait', {
			selector: toRoleSelector(target),
			timeoutMs: TARGET_WAIT_MS,
		});
		return !waited.isError;
	}

	/** Asks the healer for the element that matches the step's intent on the current page. */
	private async healTarget(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
		heal: BrowserScriptHealer,
	): Promise<{ ref: string; target: BrowserScriptTarget } | undefined> {
		const result = await server.callScriptTool('browser_snapshot', { interactive: true });
		const snapshot = result.structuredContent?.snapshot;
		if (result.isError || typeof snapshot !== 'string') return undefined;

		const ref = await heal({ step, snapshot });
		if (!ref) return undefined;

		// Only a ref that is on the page counts, because the model can invent one. A target
		// with no name can't be saved as a step: it would match any unnamed element of that role.
		const target = targetForRef(snapshot, ref);
		return target?.name ? { ref, target } : undefined;
	}

	private async checkExpectation(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
	): Promise<string | undefined> {
		if (step.expect?.textVisible) {
			const waited = await server.callScriptTool('browser_wait', {
				text: step.expect.textVisible,
				timeoutMs: EXPECT_TIMEOUT_MS,
			});
			if (waited.isError) {
				return `Expected the page to show "${step.expect.textVisible}"`;
			}
		}

		if (step.expect?.urlIncludes) {
			const url = await this.currentUrl(server);
			if (!url?.includes(step.expect.urlIncludes)) {
				return `Expected the URL to include "${step.expect.urlIncludes}", but it is "${url ?? 'unknown'}"`;
			}
		}

		return undefined;
	}

	private async currentUrl(server: BrowserLocalMcpServer): Promise<string | undefined> {
		const result = await server.callScriptTool('browser_tab_list', {});
		const pages = result.structuredContent?.pages;
		if (!Array.isArray(pages)) return undefined;
		const active: unknown = pages.find((page: unknown) => isRecord(page) && page.active === true);
		return isRecord(active) && typeof active.url === 'string' ? active.url : undefined;
	}
}

interface StepOutcome {
	error?: string;
	healedTarget?: BrowserScriptTarget;
}

/**
 * Reads the role and accessible name of a ref from a snapshot line, such as
 * `- button "Submit" [ref=e12]`. Returns `undefined` when the ref is not in the snapshot.
 */
export function targetForRef(snapshot: string, ref: string): BrowserScriptTarget | undefined {
	for (const line of snapshot.split('\n')) {
		if (!line.includes(`[ref=${ref}]`)) continue;
		const match = /^\s*-\s+([a-z][\w-]*)(?:\s+"((?:[^"\\]|\\.)*)")?/.exec(line);
		if (!match) return undefined;
		return { role: match[1], name: match[2] === undefined ? '' : unquote(match[2]) };
	}
	return undefined;
}

function unquote(quoted: string): string {
	try {
		const parsed: unknown = JSON.parse(`"${quoted}"`);
		return typeof parsed === 'string' ? parsed : quoted;
	} catch {
		return quoted;
	}
}

function errorText(
	structured: Record<string, unknown> | undefined,
	content: Array<{ type: string; text?: string }>,
): string {
	if (typeof structured?.error === 'string') return structured.error;
	const text = content.find((part) => part.type === 'text')?.text;
	return text ?? 'The browser step failed';
}
