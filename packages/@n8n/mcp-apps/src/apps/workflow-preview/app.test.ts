import { createApp, nextTick, ref, shallowRef, type App as VueApp } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '@mcp-apps/i18n';
import { WORKFLOW_PREVIEW_ORIGIN } from '@mcp-apps/server/constants';
import { telemetry } from '@mcp-apps/telemetry';

import App from './App.vue';
import { WORKFLOW_PREVIEW_TELEMETRY_EVENTS as events } from './constants';

const toolResult = shallowRef<unknown>();
const callServerTool = vi.fn();
const sendSizeChanged = vi.fn().mockResolvedValue(undefined);
const getHostCapabilities = vi.fn();

// The design system loads icon modules and canvas APIs that jsdom does not provide.
vi.mock('@n8n/design-system', () => ({ N8nIcon: 'span', N8nSpinner: 'span', N8nButton: 'button' }));

vi.mock('@mcp-apps/composables/use-mcp-host-app', () => ({
	useMcpHostApp: () => ({
		app: shallowRef({ callServerTool, sendSizeChanged, getHostCapabilities }),
		connectionStatus: ref('connected'),
		hostContext: ref(),
		hostVersion: ref({ name: 'host', version: '1' }),
		toolResult,
	}),
}));

let mounted: VueApp;
const root = document.createElement('div');

async function mountPreview(frameDomains?: string[]) {
	vi.spyOn(telemetry, 'track');
	getHostCapabilities.mockReturnValue({ sandbox: { csp: { frameDomains } } });
	callServerTool.mockResolvedValue({
		structuredContent: { workflow: { id: 'wf', nodes: [{ id: 'first' }], connections: {} } },
	});
	document.body.appendChild(root);
	mounted = createApp(App).use(i18n);
	mounted.mount(root);
	toolResult.value = { url: 'https://example.com/workflow/wf', workflowId: 'wf' };
	await nextTick();
	await nextTick();
}

afterEach(() => {
	mounted.unmount();
	root.remove();
	toolResult.value = undefined;
	vi.useRealTimers();
	vi.clearAllMocks();
});

function violation(disposition: string) {
	document.dispatchEvent(
		Object.assign(new Event('securitypolicyviolation'), {
			blockedURI: WORKFLOW_PREVIEW_ORIGIN,
			effectiveDirective: 'frame-src',
			disposition,
		}),
	);
}

describe('workflow preview app', () => {
	it('tries an unknown policy and collapses if the iframe never becomes ready', async () => {
		vi.useFakeTimers();
		await mountPreview();
		expect(root.querySelector('iframe')).not.toBeNull();
		await vi.advanceTimersByTimeAsync(8000);
		expect(root.querySelector('main')).toBeNull();
		expect(sendSizeChanged).toHaveBeenCalledWith({ height: 0 });
		expect(telemetry.track).toHaveBeenCalledWith(
			events.PREVIEW_RENDER_FAILED,
			expect.objectContaining({ reason: 'preview_ready_timeout' }),
		);
	});

	it('collapses on an enforced CSP block for the preview, not a report-only warning', async () => {
		await mountPreview();
		violation('report');
		await nextTick();
		expect(root.querySelector('iframe')).not.toBeNull();
		violation('enforce');
		await nextTick();
		expect(root.querySelector('main')).toBeNull();
		expect(telemetry.track).toHaveBeenCalledWith(
			events.PREVIEW_RENDER_FAILED,
			expect.objectContaining({ reason: 'frame_blocked' }),
		);
	});

	it('sends the workflow only to the ready preview and keeps it visible', async () => {
		vi.useFakeTimers();
		await mountPreview([WORKFLOW_PREVIEW_ORIGIN]);
		const frame = root.querySelector('iframe')!.contentWindow!;
		const post = vi.spyOn(frame, 'postMessage').mockImplementation(() => {});
		function ready(source = frame, origin = WORKFLOW_PREVIEW_ORIGIN) {
			const data = JSON.stringify({ command: 'n8nReady' });
			window.dispatchEvent(new MessageEvent('message', { source, origin, data }));
		}
		ready(window);
		ready(frame, 'https://other.example');
		expect(post).not.toHaveBeenCalled();
		ready();
		violation('enforce');
		await vi.advanceTimersByTimeAsync(8000);
		expect(post).toHaveBeenCalledExactlyOnceWith(
			expect.stringContaining('"command":"openWorkflow"'),
			WORKFLOW_PREVIEW_ORIGIN,
		);
		expect(post.mock.calls[0][0]).not.toContain('previewRequestId');
		expect(telemetry.track).toHaveBeenCalledWith(
			events.PREVIEW_RENDERED_SUCCESSFULLY,
			expect.objectContaining({ workflow_id: 'wf' }),
		);
		expect(root.querySelector('iframe')).not.toBeNull();
		expect(sendSizeChanged).not.toHaveBeenCalled();
	});

	it('keeps the workflow link for a failed details request', async () => {
		callServerTool.mockResolvedValueOnce({ isError: true });
		await mountPreview([WORKFLOW_PREVIEW_ORIGIN]);
		expect(root.textContent).toContain('View your workflow in n8n');
		expect(sendSizeChanged).not.toHaveBeenCalled();
	});

	it('collapses without fetching the workflow when the host denies the preview domain', async () => {
		await mountPreview([]);
		expect(root.querySelector('main')).toBeNull();
		expect(sendSizeChanged).toHaveBeenCalledWith({ height: 0 });
		expect(callServerTool).not.toHaveBeenCalled();
		expect(telemetry.track).toHaveBeenCalledWith(
			events.PREVIEW_RENDER_FAILED,
			expect.objectContaining({ reason: 'frame_blocked', workflow_id: 'wf' }),
		);
	});
});
