import { AGENT_BUILDER_STANDALONE_KEY } from '../components/agentBuilderInjectionKeys';
import {
	AGENT_CHAT_MARKDOWN_HOST_KEY,
	AGENT_CHAT_RICH_REPLIES_KEY,
	AGENT_CHAT_SHARE_KEY,
	type AgentChatMarkdownHost,
} from '../components/agentChatInjectionKeys';
import { flushPromises, mount } from '@vue/test-utils';
import { computed } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentMarkdownChunk from '../components/AgentMarkdownChunk.vue';

const routerPush = vi.fn();

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: routerPush }),
}));

const copy = vi.fn();
vi.mock('@n8n/composables/useClipboard', () => ({ useClipboard: () => ({ copy }) }));

const readBlob = async (blob: Blob) =>
	await new Promise<string>((resolve) => {
		const reader = new FileReader();
		reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
		reader.readAsText(blob);
	});

const toast = vi.hoisted(() => ({ showMessage: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const saveAs = vi.hoisted(() => vi.fn());
vi.mock('file-saver', () => ({ saveAs }));

describe('AgentMarkdownChunk', () => {
	beforeEach(() => {
		routerPush.mockReset();
	});
	it('opens agent Preview links outside the standalone Agents UI through the provider', async () => {
		const openAgentChatPreview = vi.fn(() => true);
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '[Preview](/projects/p1/agents/a1/preview)' },
			global: { provide: { openAgentChatPreview } },
		});
		let prevented: boolean | undefined;
		wrapper.element.addEventListener('click', (event: Event) => {
			prevented = event.defaultPrevented;
			event.preventDefault();
		});
		await wrapper.get('a').trigger('click');
		expect(prevented).toBe(true);
		expect(openAgentChatPreview).toHaveBeenCalledExactlyOnceWith('a1', 'p1');
		expect(routerPush).not.toHaveBeenCalled();
		expect(wrapper.get('a').attributes('href')).toBe('/projects/p1/agents/a1?openPreview=true');
	});

	it('opens a link to a resource of the host in the host preview', async () => {
		const openWorkflowPreview = vi.fn(() => true);
		const host: AgentChatMarkdownHost = {
			resources: () => [{ type: 'workflow', id: 'w1', name: 'Weekly report' }],
			linkableResources: () => [],
			artifactLinks: {
				artifactHref: (_type, id) => `/workflow/${id}`,
				routerPathHref: (path) => path,
				toRouterPath: (href) => ({ pathname: href, fullPath: href }),
			},
		};
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '[Weekly report](/workflow/w1)' },
			global: {
				provide: { openWorkflowPreview, [AGENT_CHAT_MARKDOWN_HOST_KEY as symbol]: host },
			},
		});
		// The markdown renders its resource links after it mounts.
		await flushPromises();
		let prevented: boolean | undefined;
		wrapper.element.addEventListener('click', (event: Event) => {
			prevented = event.defaultPrevented;
			event.preventDefault();
		});
		await wrapper.get('a').trigger('click');
		expect(prevented).toBe(true);
		expect(openWorkflowPreview).toHaveBeenCalledExactlyOnceWith('w1');
	});

	it('routes agent Preview links outside the standalone Agents UI without a provider', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '[Preview](/projects/p1/agents/a1/preview)' },
		});
		await wrapper.get('a').trigger('click');
		expect(routerPush).toHaveBeenCalledExactlyOnceWith('/projects/p1/agents/a1?openPreview=true');
	});

	it('draws a json fence as a tree when rich replies are on', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```json\n{"name":"Ada"}\n```' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-chat-json-tree"]').exists()).toBe(true);
		expect(wrapper.text()).toContain('Ada');
	});

	it('copies the whole json object from the tree copy button', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```json\n{"name":"Ada"}\n```' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		await wrapper.get('[data-test-id="agent-chat-block-copy"]').trigger('click');
		expect(copy).toHaveBeenCalledWith(JSON.stringify({ name: 'Ada' }, null, 2));
	});

	it('saves the json object as data.json', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```json\n{"name":"Ada"}\n```' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		await wrapper.get('[data-test-id="agent-chat-block-save"]').trigger('click');
		const [blob, name] = saveAs.mock.calls.at(-1) as [Blob, string];
		expect(name).toBe('data.json');
		expect(await readBlob(blob)).toBe(JSON.stringify({ name: 'Ada' }, null, 2));
	});

	it('has no copy button on an html page', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```html\n<p>Hello</p>\n```' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-chat-block-copy"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-chat-block-save"]').exists()).toBe(true);
	});

	it('saves the html page as a standalone index.html without scripts', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```html\n<p>Hello</p><script>alert(1)</script>\n```' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		await wrapper.get('[data-test-id="agent-chat-block-save"]').trigger('click');
		const [blob, name] = saveAs.mock.calls.at(-1) as [Blob, string];
		const text = await readBlob(blob);
		expect(name).toBe('index.html');
		expect(text).toContain('<!doctype html>');
		expect(text).toContain('Hello');
		expect(text).not.toContain('<script');
	});

	it('shares a json block as a public link', async () => {
		vi.useFakeTimers();
		const share = vi.fn().mockResolvedValue('http://localhost:5678/agent-shares/t/abc');
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```json\n{"name":"Ada"}\n```' },
			global: {
				provide: {
					[AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true),
					[AGENT_CHAT_SHARE_KEY as symbol]: share,
				},
			},
		});
		await flushPromises();
		await wrapper.get('[data-test-id="agent-chat-block-share"]').trigger('click');

		expect(share).toHaveBeenCalledWith({
			kind: 'json',
			content: JSON.stringify({ name: 'Ada' }, null, 2),
		});
		// The link waits for the spinner pause.
		expect(wrapper.find('[data-test-id="agent-chat-share-link"]').exists()).toBe(false);
		await vi.advanceTimersByTimeAsync(1000);
		await flushPromises();
		vi.useRealTimers();

		expect(wrapper.get('[data-test-id="agent-chat-share-link"]').text()).toContain(
			'/agent-shares/t/abc',
		);
		expect(copy).toHaveBeenCalledWith('http://localhost:5678/agent-shares/t/abc');
	});

	it('has no share button when the chat cannot share', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```json\n{"name":"Ada"}\n```' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-chat-block-share"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-chat-block-copy"]').exists()).toBe(true);
	});

	it('draws an html fence in a sandboxed page when rich replies are on', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```html\n<p>Hello</p><script>alert(1)</script>\n```' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		const frame = wrapper.get('iframe');
		// Same-origin only so the frame can size itself. No allow-scripts, so no script runs.
		expect(frame.attributes('sandbox')).toBe('allow-same-origin');
		expect(frame.attributes('srcdoc')).toContain('Hello');
		expect(frame.attributes('srcdoc')).not.toContain('<script');
	});

	it('draws an n8n-ui fence as a table when rich replies are on', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: {
				source: '```n8n-ui\n{"type":"table","columns":["Name"],"rows":[["Ada"]]}\n```',
			},
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		expect(wrapper.get('[data-test-id="agent-chat-ui"]').text()).toContain('Ada');
	});

	it('shows a spinner while a fence is still open, then the tree once it closes', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: 'Here:\n```json\n{"name":"Ad' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-chat-generating"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-chat-json-tree"]').exists()).toBe(false);

		await wrapper.setProps({ source: 'Here:\n```json\n{"name":"Ada"}\n```' });
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-chat-generating"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-chat-json-tree"]').exists()).toBe(true);
	});

	it('keeps the same placeholder element while a fence streams in', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: 'Here:\n```json\n{"a' },
			global: {
				provide: { [AGENT_CHAT_RICH_REPLIES_KEY as symbol]: computed(() => true) },
			},
		});
		await flushPromises();
		const first = wrapper.get('[data-test-id="agent-chat-generating"]').element;

		for (const source of [
			'Here:\n```json\n{"a":1,',
			'Here:\n```json\n{"a":1,"b":[2,3',
			'Here:\n```json\n{"a":1,"b":[2,3],"c":',
		]) {
			await wrapper.setProps({ source });
			await flushPromises();
			// A new element would restart every CSS animation, so the placeholder would look frozen.
			expect(wrapper.get('[data-test-id="agent-chat-generating"]').element).toBe(first);
		}
	});

	it('keeps a json fence as code when rich replies are off', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			props: { source: '```json\n{"name":"Ada"}\n```' },
		});
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-chat-json-tree"]').exists()).toBe(false);
		expect(wrapper.text()).toContain('Ada');
	});

	it.each(['#agent-build', '#agent-edit'])(
		'keeps %s as a native link outside the standalone Agents UI',
		async (href) => {
			const wrapper = mount(AgentMarkdownChunk, {
				props: { source: `[Build](${href})`, canOpenBuild: true },
			});
			let prevented: boolean | undefined;
			wrapper.element.addEventListener('click', (event: Event) => {
				prevented = event.defaultPrevented;
				event.preventDefault();
			});
			await wrapper.get('a').trigger('click');
			expect(prevented).toBe(false);
			expect(wrapper.emitted('open-build')).toBeUndefined();
			expect(routerPush).not.toHaveBeenCalled();
			expect(wrapper.get('a').attributes('href')).toBe(href);
		},
	);

	it.each([
		['#agent-build', false],
		['#agent-edit', true],
	] as const)('opens the Test-only Build link %s without navigation', async (href, edit) => {
		const wrapper = mount(AgentMarkdownChunk, {
			global: { provide: { [AGENT_BUILDER_STANDALONE_KEY as symbol]: true } },
			props: { source: `[Open Build](${href})`, canOpenBuild: true },
		});
		const prevented = vi.fn();
		wrapper.element.addEventListener('click', (event: Event) => prevented(event.defaultPrevented));
		await wrapper.get('a').trigger('click');
		expect(prevented).toHaveBeenCalledExactlyOnceWith(true);
		expect(wrapper.emitted('open-build')).toEqual([[edit]]);
		expect(routerPush).not.toHaveBeenCalled();
		await wrapper.setProps({ canOpenBuild: false });
		expect(wrapper.find('a').exists()).toBe(false);
		expect(wrapper.text()).toBe('Open Build');
	});

	it('routes legacy agent Preview links to the builder dock', async () => {
		const wrapper = mount(AgentMarkdownChunk, {
			global: { provide: { [AGENT_BUILDER_STANDALONE_KEY as symbol]: true } },
			props: {
				source: '[Preview](/projects/project-1/agents/agent-1/preview)',
			},
		});

		await wrapper.find('a').trigger('click');

		expect(routerPush).toHaveBeenCalledExactlyOnceWith(
			'/projects/project-1/agents/agent-1?openPreview=true',
		);
	});

	it('opens agent Preview links in the embedded Instance AI panel', async () => {
		const openAgentChatPreview = vi.fn(() => true);
		const wrapper = mount(AgentMarkdownChunk, {
			props: {
				source: '[Preview](/projects/project-1/agents/agent-1?openPreview=true)',
			},
			global: { provide: { openAgentChatPreview, [AGENT_BUILDER_STANDALONE_KEY as symbol]: true } },
		});

		await wrapper.find('a').trigger('click');

		expect(openAgentChatPreview).toHaveBeenCalledExactlyOnceWith('agent-1', 'project-1');
		expect(routerPush).not.toHaveBeenCalled();
	});

	it.each([{ metaKey: true }, { ctrlKey: true }])(
		'keeps master modifier-click handling outside the standalone Agents UI: %o',
		async (modifier) => {
			const openAgentChatPreview = vi.fn(() => true);
			const wrapper = mount(AgentMarkdownChunk, {
				props: { source: '[Preview](/projects/p1/agents/a1/preview)' },
				global: { provide: { openAgentChatPreview } },
			});
			await wrapper.get('a').trigger('click', modifier);
			expect(openAgentChatPreview).toHaveBeenCalledExactlyOnceWith('a1', 'p1');
			expect(routerPush).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ metaKey: true, embedded: false, standalone: true },
		{ ctrlKey: true, embedded: false, standalone: true },
		{ metaKey: true, embedded: true, standalone: true },
		{ ctrlKey: true, embedded: true, standalone: true },
		{ metaKey: true, embedded: false, standalone: false },
		{ ctrlKey: true, embedded: false, standalone: false },
	])(
		'preserves modifier-click navigation with provider $embedded in standalone $standalone',
		async ({ embedded, standalone, ...modifier }) => {
			const openAgentChatPreview = vi.fn(() => true);
			const wrapper = mount(AgentMarkdownChunk, {
				props: { source: '[Preview](/projects/project-1/agents/agent-1/preview)' },
				global: {
					provide: {
						...(embedded ? { openAgentChatPreview } : {}),
						[AGENT_BUILDER_STANDALONE_KEY as symbol]: standalone,
					},
				},
			});
			const link = wrapper.get('a');
			let prevented: boolean | undefined;
			wrapper.element.addEventListener(
				'click',
				(event: Event) => {
					prevented = event.defaultPrevented;
					event.preventDefault();
				},
				{ once: true },
			);
			await link.trigger('click', modifier);
			expect(prevented).toBe(false);
			expect(openAgentChatPreview).not.toHaveBeenCalled();
			expect(routerPush).not.toHaveBeenCalled();
			expect(link.attributes('href')).toBe('/projects/project-1/agents/agent-1?openPreview=true');
		},
	);
});
