import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toArtifactTurns } from '../agentTreeArtifactTurns';
import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';
import { IconBodyLoaderKey } from '@n8n/design-system';
import { nextTick, reactive, ref } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { getTooltip } from '@/__tests__/utils';
import type {
	AgentSessionFile,
	InstanceAiAgentNode,
	InstanceAiHandoffContext,
	InstanceAiMessage,
	TaskList,
} from '@n8n/api-types';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ResourceEntry } from '../useResourceRegistry';
import InstanceAiArtifactsPanel from '../components/InstanceAiArtifactsPanel.vue';
import { createArtifactTestRouter } from './artifactTestRouter';
import { handoffContextKey } from '@/features/ai/instanceAi/instanceAi.handoffContext';

const previewContextKey = handoffContextKey({
	source: 'agent-preview',
	agentId: 'agent-1',
	threadId: 'preview-thread-1',
});

const storeState = reactive({
	id: 'thread-1',
	currentTasks: undefined as TaskList | undefined,
	producedArtifacts: new Map<string, ResourceEntry>(),
	messages: [] as Array<{
		role: string;
		context?: Record<string, unknown>;
		agentTree?: InstanceAiAgentNode;
	}>,
	get artifactTurns() {
		// The fixtures fill only the fields that the panel reads.
		return toArtifactTurns(this.messages as InstanceAiMessage[]);
	},
	projectId: undefined as string | undefined,
	hydrationStatus: 'ready' as 'idle' | 'hydrating' | 'ready',
});
const metadataState = ref<Record<string, unknown> | undefined>(undefined);
const updateThreadMetadataMock = vi.fn(
	async (_threadId: string, metadata: Record<string, unknown>) => {
		metadataState.value = { ...metadataState.value, ...metadata };
	},
);

vi.mock('../instanceAi.store', () => ({
	useThread: vi.fn(() => storeState),
	useInstanceAiStore: vi.fn(() => ({
		getThreadMetadata: vi.fn(() => metadataState.value),
		updateThreadMetadata: updateThreadMetadataMock,
	})),
}));

const sessionFilesState = {
	enabled: ref(true),
	files: ref<AgentSessionFile[]>([]),
	loading: ref(false),
	error: ref(false),
	fileHref: (fileId: string) => `/rest/files/${fileId}`,
};
let sessionFilesProvided = false;

vi.mock('@/features/ai/instanceAi/composables/useAssistantSessionFiles', () => ({
	injectAssistantSessionFiles: () => (sessionFilesProvided ? sessionFilesState : undefined),
}));

const sessionFile: AgentSessionFile = {
	fileId: 'f-1',
	fileName: 'reports/q1.csv',
	mimeType: 'text/csv',
	sizeBytes: 3,
	source: 'sandbox',
	createdAt: '2026-10-29T10:00:00.000Z',
};

const renderComponent = createComponentRenderer(InstanceAiArtifactsPanel, {
	pinia: createTestingPinia(),
	global: {
		plugins: [createArtifactTestRouter()],
		provide: {
			// Lucide-only icons (outside the curated set) need the async body loader.
			[IconBodyLoaderKey as symbol]: async () => '<path d="M1 1"/>',
		},
	},
});

describe('InstanceAiArtifactsPanel', () => {
	beforeEach(() => {
		storeState.currentTasks = undefined;
		storeState.producedArtifacts = new Map<string, ResourceEntry>();
		storeState.projectId = 'proj-1';
		storeState.hydrationStatus = 'ready';
		storeState.messages = [];
		metadataState.value = undefined;
		updateThreadMetadataMock.mockClear();
		useProjectsStore().myProjects = [];
		sessionFilesProvided = false;
		sessionFilesState.enabled.value = true;
		sessionFilesState.files.value = [];
		sessionFilesState.loading.value = false;
		sessionFilesState.error.value = false;
	});

	it('hides the artifacts section in the embed variant and keeps the other sections', () => {
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			['wf-1', { type: 'workflow', id: 'wf-1', name: 'Sales follow-up workflow' }],
		]);
		storeState.currentTasks = {
			tasks: [{ id: 'task-1', description: 'Build the workflow', status: 'done' }],
		};

		const { queryByText, getByText } = renderComponent({ props: { variant: 'embed' } });

		expect(queryByText('Artifacts')).not.toBeInTheDocument();
		expect(queryByText('Sales follow-up workflow')).not.toBeInTheDocument();
		expect(getByText('Project')).toBeInTheDocument();
		expect(getByText('Build the workflow')).toBeInTheDocument();
	});

	describe('files', () => {
		beforeEach(() => {
			sessionFilesProvided = true;
		});

		it.each([
			{ case: 'on the current runtime', provided: false, enabled: true },
			{ case: 'with the flag off', provided: true, enabled: false },
		])('shows no files section $case', ({ provided, enabled }) => {
			sessionFilesProvided = provided;
			sessionFilesState.enabled.value = enabled;

			const { queryByTestId, queryByText } = renderComponent();

			expect(queryByTestId('session-files-list')).not.toBeInTheDocument();
			expect(queryByText('Files')).not.toBeInTheDocument();
		});

		it('links each file to its download with the base name', () => {
			sessionFilesState.files.value = [sessionFile];

			const { getByTestId } = renderComponent();

			const link = getByTestId('session-file-link');
			expect(link).toHaveTextContent('reports/q1.csv');
			expect(link).toHaveAttribute('href', '/rest/files/f-1');
			expect(link).toHaveAttribute('download', 'q1.csv');
		});

		it('shows the creation date in a tooltip', async () => {
			sessionFilesState.files.value = [{ ...sessionFile, createdAt: '2026-10-29T10:00:00.000' }];

			const { getByTestId } = renderComponent();
			await userEvent.hover(getByTestId('session-file-link'));

			/** The year shows only for a date outside the current year. **/
			await waitFor(() =>
				expect(getTooltip()).toHaveTextContent(/^Created Oct 29(, 2026)? 10:00:00$/),
			);
		});

		it.each([
			{ fileName: 'chart.png', mimeType: 'image/png', icon: 'image' },
			{ fileName: 'clip.mp4', mimeType: 'video/mp4', icon: 'video' },
			{ fileName: 'voice.mp3', mimeType: 'audio/mpeg', icon: 'volume-2' },
			{ fileName: 'out/data.json', mimeType: 'application/json', icon: 'json' },
			{ fileName: 'Q1.CSV', mimeType: 'text/csv', icon: 'table' },
			{ fileName: 'notes.md', mimeType: 'text/markdown', icon: 'markdown' },
			{ fileName: 'page.mdx', mimeType: 'text/plain', icon: 'markdown' },
			{ fileName: 'bundle.zip', mimeType: 'application/zip', icon: 'file-archive' },
			{ fileName: 'main.py', mimeType: 'text/x-python', icon: 'file-code' },
			{ fileName: 'report.pdf', mimeType: 'application/pdf', icon: 'file-text' },
			{ fileName: 'data.bin', mimeType: 'application/octet-stream', icon: 'file' },
			{ fileName: '.env', mimeType: 'text/plain', icon: 'file' },
		])('shows the $icon icon for $fileName', ({ fileName, mimeType, icon }) => {
			sessionFilesState.files.value = [{ ...sessionFile, fileName, mimeType }];

			const { getByTestId } = renderComponent();

			expect(getByTestId('session-file-link').querySelector('[data-icon]')).toHaveAttribute(
				'data-icon',
				icon,
			);
		});

		it('shows the empty state when the session has no files', () => {
			const { getByTestId } = renderComponent();

			expect(getByTestId('session-files-empty')).toHaveTextContent('No files in this session yet');
		});

		it('shows a loading row instead of the empty state while the first load runs', () => {
			sessionFilesState.loading.value = true;

			const { getByTestId, queryByTestId } = renderComponent();

			expect(getByTestId('session-files-loading')).toBeInTheDocument();
			expect(queryByTestId('session-files-empty')).not.toBeInTheDocument();
		});

		it('keeps the list while it reloads', () => {
			sessionFilesState.files.value = [sessionFile];
			sessionFilesState.loading.value = true;

			const { getByTestId, queryByTestId } = renderComponent();

			expect(getByTestId('session-file-link')).toBeInTheDocument();
			expect(queryByTestId('session-files-loading')).not.toBeInTheDocument();
		});

		it('shows an error instead of the list when loading failed', () => {
			sessionFilesState.files.value = [sessionFile];
			sessionFilesState.error.value = true;

			const { getByTestId, queryByTestId } = renderComponent();

			expect(getByTestId('session-files-error')).toHaveTextContent(
				'Could not load the session files',
			);
			expect(queryByTestId('session-file-link')).not.toBeInTheDocument();
		});
	});

	it('shows the project name once the thread project is known', () => {
		useProjectsStore().myProjects = [
			{ id: 'proj-1', name: 'Marketing', type: 'team', icon: { type: 'icon', value: 'layers' } },
		] as ProjectListItem[];

		const { getByText, queryByText, queryByTestId } = renderComponent();

		expect(getByText('Marketing')).toBeInTheDocument();
		expect(queryByText('Unknown project')).not.toBeInTheDocument();
		expect(queryByTestId('instance-ai-artifacts-project-loading')).not.toBeInTheDocument();
	});

	it('shows skeletons instead of "Unknown project" and "No artifacts yet" until hydration is ready', async () => {
		storeState.projectId = undefined;
		storeState.hydrationStatus = 'hydrating';

		const { getByTestId, queryByTestId, queryByText, getByText } = renderComponent();

		expect(getByTestId('instance-ai-artifacts-project-loading')).toBeInTheDocument();
		expect(getByTestId('instance-ai-artifacts-list-loading')).toBeInTheDocument();
		expect(queryByText('Unknown project')).not.toBeInTheDocument();
		expect(queryByText('No artifacts yet')).not.toBeInTheDocument();

		storeState.hydrationStatus = 'ready';
		await nextTick();

		expect(queryByTestId('instance-ai-artifacts-project-loading')).not.toBeInTheDocument();
		expect(queryByTestId('instance-ai-artifacts-list-loading')).not.toBeInTheDocument();
		expect(getByText('Unknown project')).toBeInTheDocument();
		expect(getByText('No artifacts yet')).toBeInTheDocument();
	});

	it('keeps the empty artifacts section visible without an empty tasks section', () => {
		const { getByText, getByTestId, queryByText } = renderComponent();

		expect(getByTestId('instance-ai-artifacts-sidebar')).toBeInTheDocument();
		expect(getByTestId('instance-ai-artifacts-sidebar-group')).toBeInTheDocument();
		expect(getByText('No artifacts yet')).toBeInTheDocument();
		expect(queryByText('To-do list')).not.toBeInTheDocument();
		expect(queryByText('No tasks yet')).not.toBeInTheDocument();
	});

	it('opens artifacts in preview and shows tasks without progress counts', async () => {
		const openWorkflowPreview = vi.fn();
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			[
				'wf-1',
				{
					type: 'workflow',
					id: 'wf-1',
					name: 'Sales follow-up workflow',
				},
			],
		]);
		storeState.currentTasks = {
			tasks: [
				{ id: 'task-1', description: 'Build the workflow', status: 'done' },
				{ id: 'task-2', description: 'Review the workflow', status: 'in_progress' },
			],
		};

		const { getByRole, getByText, queryByText } = renderComponent({
			global: {
				provide: {
					openWorkflowPreview,
				},
			},
		});

		const artifactLink = getByRole('link', { name: 'Open Sales follow-up workflow' });
		expect(artifactLink).toHaveAttribute('href', '/workflow/wf-1');
		expect(getByText('To-do list')).toBeInTheDocument();
		expect(getByText('Build the workflow')).toBeInTheDocument();
		expect(queryByText('1/2')).not.toBeInTheDocument();

		await fireEvent.click(artifactLink);

		expect(openWorkflowPreview).toHaveBeenCalledWith('wf-1');
	});

	it('renders agent preview handoff context using the matching agent name', () => {
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]);
		storeState.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
				},
			},
		];

		const { getByText, getAllByTestId } = renderComponent();

		expect(getByText('Context')).toBeInTheDocument();
		expect(getByText('SEO Auditor session')).toBeInTheDocument();
		expect(getByText('Preview session')).toBeInTheDocument();
		expect(getAllByTestId('instance-ai-context-row')).toHaveLength(1);
	});

	it('renders agent preview handoff context as agent name + session title when carried', async () => {
		storeState.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
					agentName: 'SEO Auditor',
					// Lucide-only name outside the curated N8nIcon set — must still render.
					agentIcon: 'megaphone',
					sessionTitle: 'Help with tone',
				},
			},
		];

		const { getByText, container } = renderComponent();

		expect(getByText('SEO Auditor — Help with tone')).toBeInTheDocument();
		await waitFor(() => {
			expect(container.querySelector('[data-icon="megaphone"]')).toBeInTheDocument();
		});
	});

	it('renders agent preview handoff context as the session title when only it is carried', () => {
		storeState.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
					sessionTitle: 'Help with tone',
				},
			},
		];

		const { getByText } = renderComponent();

		expect(getByText('Help with tone')).toBeInTheDocument();
	});

	it('renders credential handoff context as credential setup', () => {
		storeState.messages = [
			{
				role: 'user',
				context: {
					source: 'credential-modal',
					credential: {
						credentialType: 'gmailOAuth2',
						displayName: 'Gmail OAuth2 API',
					},
				},
			},
		];

		const { getByText } = renderComponent();

		expect(getByText('Context')).toBeInTheDocument();
		expect(getByText('Gmail OAuth2 API')).toBeInTheDocument();
		expect(getByText('Credential setup')).toBeInTheDocument();
	});

	it('renders pending handoff context from the composer before any message is sent', () => {
		const pendingComposerContext = ref<InstanceAiHandoffContext | null>({
			source: 'agent-preview' as const,
			agentId: 'agent-1',
			threadId: 'preview-thread-1',
			agentName: 'SEO Auditor',
		});

		const { getByText, getAllByTestId } = renderComponent({
			global: {
				provide: {
					pendingComposerContext,
				},
			},
		});

		expect(getByText('Context')).toBeInTheDocument();
		expect(getByText('SEO Auditor session')).toBeInTheDocument();
		expect(getByText('Preview session')).toBeInTheDocument();
		expect(getAllByTestId('instance-ai-context-row')).toHaveLength(1);
	});

	it('does not duplicate pending handoff context after it is also on a user message', () => {
		const pendingComposerContext = ref({
			source: 'agent-preview' as const,
			agentId: 'agent-1',
			threadId: 'preview-thread-1',
			agentName: 'SEO Auditor',
		});
		storeState.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
					agentName: 'SEO Auditor',
				},
			},
		];

		const { getAllByTestId } = renderComponent({
			global: {
				provide: {
					pendingComposerContext,
				},
			},
		});

		expect(getAllByTestId('instance-ai-context-row')).toHaveLength(1);
	});

	it('asks the composer owner to clear a pending handoff on dismiss', async () => {
		const pendingComposerContext = ref<InstanceAiHandoffContext | null>({
			source: 'agent-preview' as const,
			agentId: 'agent-1',
			threadId: 'preview-thread-1',
			agentName: 'SEO Auditor',
		});
		const dismissPendingComposerContext = vi.fn((key: string) => {
			pendingComposerContext.value = null;
			return key === previewContextKey;
		});

		const { getByTestId, queryByText } = renderComponent({
			global: {
				provide: {
					pendingComposerContext,
					dismissPendingComposerContext,
				},
			},
		});

		await fireEvent.click(getByTestId('instance-ai-context-dismiss'));

		expect(pendingComposerContext.value).toBeNull();
		expect(dismissPendingComposerContext).toHaveBeenCalledWith(previewContextKey);
		expect(updateThreadMetadataMock).not.toHaveBeenCalled();
		expect(queryByText('SEO Auditor session')).not.toBeInTheDocument();
	});

	it('keeps sent context visible when its pending copy is dismissed', async () => {
		const pendingComposerContext = ref<InstanceAiHandoffContext | null>({
			source: 'agent-preview' as const,
			agentId: 'agent-1',
			threadId: 'preview-thread-1',
			agentName: 'SEO Auditor',
		});
		const dismissPendingComposerContext = vi.fn(() => {
			pendingComposerContext.value = null;
			return true;
		});
		storeState.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
					agentName: 'SEO Auditor',
				},
			},
		];

		const { getByTestId, queryByText } = renderComponent({
			global: {
				provide: {
					pendingComposerContext,
					dismissPendingComposerContext,
				},
			},
		});

		await fireEvent.click(getByTestId('instance-ai-context-dismiss'));

		expect(pendingComposerContext.value).toBeNull();
		expect(dismissPendingComposerContext).toHaveBeenCalledWith(previewContextKey);
		expect(updateThreadMetadataMock).not.toHaveBeenCalled();
		expect(queryByText('SEO Auditor session')).toBeInTheDocument();
	});

	it('does not partially dismiss pending context without its composer owner', async () => {
		const pendingComposerContext = ref<InstanceAiHandoffContext | null>({
			source: 'agent-preview',
			agentId: 'agent-1',
			threadId: 'preview-thread-1',
			agentName: 'SEO Auditor',
		});

		const { getByTestId, getByText } = renderComponent({
			global: {
				provide: {
					pendingComposerContext,
				},
			},
		});

		await fireEvent.click(getByTestId('instance-ai-context-dismiss'));

		expect(pendingComposerContext.value).not.toBeNull();
		expect(getByText('SEO Auditor session')).toBeInTheDocument();
		expect(updateThreadMetadataMock).not.toHaveBeenCalled();
	});

	it('renders pending credential handoff context before any message is sent', () => {
		const pendingComposerContext = ref({
			source: 'credential-modal' as const,
			credential: {
				credentialType: 'gmailOAuth2',
				displayName: 'Gmail OAuth2 API',
			},
		});

		const { getByText } = renderComponent({
			global: {
				provide: {
					pendingComposerContext,
				},
			},
		});

		expect(getByText('Context')).toBeInTheDocument();
		expect(getByText('Gmail OAuth2 API')).toBeInTheDocument();
		expect(getByText('Credential setup')).toBeInTheDocument();
	});

	it('allows the user to dismiss a context entry', async () => {
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]);
		storeState.messages = [
			{
				role: 'user',
				context: {
					source: 'agent-preview',
					agentId: 'agent-1',
					threadId: 'preview-thread-1',
				},
			},
		];

		const { getByTestId, queryByText } = renderComponent();

		await fireEvent.click(getByTestId('instance-ai-context-dismiss'));

		expect(updateThreadMetadataMock).toHaveBeenCalledWith('thread-1', {
			dismissedContextKeys: [previewContextKey],
		});
		expect(queryByText('SEO Auditor session')).not.toBeInTheDocument();
	});

	it('renders agent artifacts and opens them in the side panel', async () => {
		const openAgentPreview = vi.fn();
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]);

		const { getByRole } = renderComponent({
			global: {
				provide: {
					openAgentPreview,
				},
			},
		});

		const artifactLink = getByRole('link', { name: 'Open SEO Auditor' });
		expect(artifactLink).toHaveAttribute('href', '/projects/proj-1/agents/agent-1');
		expect(artifactLink.querySelector('[data-icon="robot"]')).toBeInTheDocument();

		const event = new MouseEvent('click', { bubbles: true, cancelable: true });
		const wasNotPrevented = artifactLink.dispatchEvent(event);

		expect(wasNotPrevented).toBe(false);
		expect(openAgentPreview).toHaveBeenCalledExactlyOnceWith('agent-1', 'proj-1');
	});

	it('opens skill artifacts in preview and keeps the chat tab when the skill is already shown', () => {
		// Returns false when the skill tab is already active.
		const openSkillPreview = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			['skill-1', { type: 'skill', id: 'skill-1', name: 'Plan trips' }],
		]);

		const { getByRole } = renderComponent({
			global: {
				provide: {
					openSkillPreview,
				},
			},
		});

		const artifactLink = getByRole('link', { name: 'Open Plan trips' });
		expect(artifactLink).toHaveAttribute(
			'href',
			'/settings/context/skills?skillsFrom=assistant_artifact&skillId=skill-1',
		);
		expect(artifactLink).not.toHaveAttribute('target');
		expect(artifactLink.querySelector('[data-icon="book-open"]')).toBeInTheDocument();

		const firstClick = new MouseEvent('click', { bubbles: true, cancelable: true });
		expect(artifactLink.dispatchEvent(firstClick)).toBe(false);

		// The row has no target="_blank", so a click that is not prevented would
		// navigate the chat tab away.
		const secondClick = new MouseEvent('click', { bubbles: true, cancelable: true });
		expect(artifactLink.dispatchEvent(secondClick)).toBe(false);

		expect(openSkillPreview).toHaveBeenNthCalledWith(1, 'skill-1');
		expect(openSkillPreview).toHaveBeenNthCalledWith(2, 'skill-1');
	});

	it('shows a spinner on the artifact row while the AI is building it', () => {
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			['agent-1', { type: 'agent', id: 'agent-1', projectId: 'proj-1', name: 'SEO Auditor' }],
			['wf-1', { type: 'workflow', id: 'wf-1', name: 'My Workflow' }],
		]);
		storeState.messages = [
			{
				role: 'assistant',
				agentTree: {
					agentId: 'root',
					role: 'orchestrator',
					status: 'active',
					textContent: '',
					reasoning: '',
					toolCalls: [
						{
							toolCallId: 'tc-select',
							toolName: 'agent_builder_select_agent',
							args: {},
							result: { ok: true, agentId: 'agent-1' },
							isLoading: false,
						},
					],
					timeline: [],
					children: [],
				} as InstanceAiAgentNode,
			},
		];

		const { getByRole } = renderComponent();

		const buildingRow = getByRole('link', { name: 'Open SEO Auditor' });
		expect(
			buildingRow.querySelector('[data-test-id="instance-ai-artifact-building-spinner"]'),
		).toBeInTheDocument();
		expect(buildingRow.querySelector('[data-icon="robot"]')).not.toBeInTheDocument();

		const idleRow = getByRole('link', { name: 'Open My Workflow' });
		expect(
			idleRow.querySelector('[data-test-id="instance-ai-artifact-building-spinner"]'),
		).not.toBeInTheDocument();
	});

	it('keeps pending agents in the preview without exposing a standalone link', () => {
		const openAgentPreview = vi.fn();
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'New Agent',
					pending: true,
				},
			],
		]);

		const { getByRole } = renderComponent({
			global: {
				provide: {
					openAgentPreview,
				},
			},
		});

		const artifactLink = getByRole('link', { name: 'Open New Agent' });
		expect(artifactLink).toHaveAttribute('href', '#');

		const normalClick = new MouseEvent('click', { bubbles: true, cancelable: true });
		expect(artifactLink.dispatchEvent(normalClick)).toBe(false);
		expect(openAgentPreview).toHaveBeenCalledExactlyOnceWith('agent-1', 'proj-1');

		openAgentPreview.mockClear();
		let wasDefaultPreventedByComponent: boolean | undefined;
		artifactLink.addEventListener('click', (event) => {
			wasDefaultPreventedByComponent = event.defaultPrevented;
		});
		const modifiedClick = new MouseEvent('click', {
			bubbles: true,
			cancelable: true,
			metaKey: true,
		});
		artifactLink.dispatchEvent(modifiedClick);

		expect(wasDefaultPreventedByComponent).toBe(true);
		expect(openAgentPreview).not.toHaveBeenCalled();
	});

	it('leaves modified agent artifact clicks to the browser', () => {
		const openAgentPreview = vi.fn();
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			[
				'agent-1',
				{
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'SEO Auditor',
				},
			],
		]);

		const { getByRole } = renderComponent({
			global: {
				provide: {
					openAgentPreview,
				},
			},
		});

		const artifactLink = getByRole('link', { name: 'Open SEO Auditor' });
		let wasDefaultPreventedByComponent: boolean | undefined;
		artifactLink.addEventListener('click', (event) => {
			wasDefaultPreventedByComponent = event.defaultPrevented;
			event.preventDefault();
		});
		const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
		artifactLink.dispatchEvent(event);

		expect(wasDefaultPreventedByComponent).toBe(false);
		expect(openAgentPreview).not.toHaveBeenCalled();
	});

	it('keeps the router base in artifact links', () => {
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			['wf-1', { type: 'workflow', id: 'wf-1', name: 'Sales workflow' }],
			['dt-1', { type: 'data-table', id: 'dt-1', name: 'Orphan table' }],
			['app-1', { type: 'app', id: 'app-1', name: 'Unscoped app' }],
			[
				'srv-1',
				{ type: 'mcp-server', id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' },
			],
		]);

		const { getByRole } = renderComponent({
			global: { plugins: [createArtifactTestRouter('/n8n/')] },
		});

		const hrefOf = (name: string) =>
			getByRole('link', { name: `Open ${name}` }).getAttribute('href');
		expect(hrefOf('Sales workflow')).toBe('/n8n/workflow/wf-1');
		expect(hrefOf('Orphan table')).toBe('/n8n/home/datatables');
		expect(hrefOf('Unscoped app')).toBe('#');
		expect(hrefOf('Marketing tools')).toBe('/n8n/projects/project-1/mcp-servers/srv-1');
	});

	it('opens the custom MCP server preview when clicking its artifact row', () => {
		const openMcpServerPreview = vi.fn();
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			[
				'srv-1',
				{ type: 'mcp-server', id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' },
			],
		]);

		const { getByRole } = renderComponent({
			global: { provide: { openMcpServerPreview } },
		});

		const link = getByRole('link', { name: 'Open Marketing tools' });
		const event = new MouseEvent('click', { bubbles: true, cancelable: true });
		link.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
		expect(openMcpServerPreview).toHaveBeenCalledExactlyOnceWith('srv-1', 'project-1');
	});

	it('lets a projectless custom MCP server artifact fall through to its list link', () => {
		const openMcpServerPreview = vi.fn();
		storeState.producedArtifacts = new Map<string, ResourceEntry>([
			['srv-1', { type: 'mcp-server', id: 'srv-1', name: 'Marketing tools' }],
		]);

		const { getByRole } = renderComponent({
			global: {
				plugins: [createArtifactTestRouter('/')],
				provide: { openMcpServerPreview },
			},
		});

		const link = getByRole('link', { name: 'Open Marketing tools' });
		expect(link.getAttribute('href')).toBe('/home/mcp-servers');
		let wasDefaultPreventedByComponent: boolean | undefined;
		link.addEventListener('click', (event) => {
			wasDefaultPreventedByComponent = event.defaultPrevented;
			event.preventDefault();
		});
		link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

		expect(wasDefaultPreventedByComponent).toBe(false);
		expect(openMcpServerPreview).not.toHaveBeenCalled();
	});
});
