import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type {
	BrowserScriptRunResult,
	BrowserScriptStep,
	BrowserScriptStepResult,
	BrowserScriptTarget,
} from 'n8n-workflow';

import type { BrowserLocalMcpServer } from './browser-local-mcp-server';
import { InstanceAiBrowserSessionService } from './instance-ai-browser-session.service';

const EXPECT_TIMEOUT_MS = 10_000;

interface ToolCall {
	name: string;
	args: Record<string, unknown>;
}

/** An exact match on role and accessible name, so a step never acts on a near match. */
export function toRoleSelector(target: BrowserScriptTarget): string {
	return `role=${target.role}[name=${JSON.stringify(target.name)}s]`;
}

export function toToolCall(step: BrowserScriptStep): ToolCall {
	const element = step.target ? { selector: toRoleSelector(step.target) } : undefined;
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

	async run(userId: string, steps: BrowserScriptStep[]): Promise<BrowserScriptRunResult> {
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
			const error = await this.runStep(server, step);
			if (error) {
				results[index] = { ...results[index], status: 'failed', error };
				return { status: 'failed', steps: results, url: await this.currentUrl(server) };
			}
			results[index] = { ...results[index], status: 'succeeded' };
		}

		return { status: 'succeeded', steps: results, url: await this.currentUrl(server) };
	}

	/** Returns the reason the step failed, or `undefined` when it succeeded. */
	private async runStep(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
	): Promise<string | undefined> {
		const call = toToolCall(step);
		const result = await server.callScriptTool(call.name, call.args);
		if (result.isError) {
			return errorText(result.structuredContent, result.content);
		}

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

function errorText(
	structured: Record<string, unknown> | undefined,
	content: Array<{ type: string; text?: string }>,
): string {
	if (typeof structured?.error === 'string') return structured.error;
	const text = content.find((part) => part.type === 'text')?.text;
	return text ?? 'The browser step failed';
}
