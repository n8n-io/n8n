import { useSettingsStore } from '@n8n/stores/settings.store';
import { EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE } from 'n8n-workflow';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, ref, type PropType } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { mockedStore } from '@/__tests__/utils';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	SKILLS_DISCOVER_EXPERIMENT,
	WORKFLOWS_IN_SKILLS_EXPERIMENT,
} from '@/app/constants/experiments';
import { useUIStore } from '@/app/stores/ui.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { configure, fireEvent, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { flushPromises } from '@vue/test-utils';
import {
	AGENT_SKILL_INSTRUCTIONS_MAX_LENGTH,
	AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH,
	AGENT_SKILL_REFERENCE_MAX_COUNT,
	type SkillDetail,
	type SkillListItem,
} from '@n8n/api-types';

import { RECOMMENDED_SKILLS } from '@/experiments/recommendedSkills/recommendedSkills';

import AgentSkillModal, {
	type AgentSkillModalData,
	type AttachableSkill,
} from '../components/AgentSkillModal.vue';
import type { AgentSkill } from '../types';
import { AgentModalTestStub } from './utils/AgentModalTestStub';

configure({ testIdAttribute: 'data-testid' });

vi.mock('@n8n/i18n', () => {
	const i18n = {
		// Interpolated values follow the key, so a test can check that a file name is shown.
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) => {
			if (key === 'agents.builder.skills.defaultName') return 'New skill';
			const values = Object.values(options?.interpolate ?? {});
			return values.length > 0 ? `${key} ${values.join(' ')}` : key;
		},
	};
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

const apiCreateSpy = vi.fn();
const {
	listAttachableSkills,
	getSkillDetail,
	getAgentSkillWorkflowAccess,
	listSkillVersions,
	getSkillVersion,
} = vi.hoisted(() => ({
	listAttachableSkills: vi.fn(),
	getSkillDetail: vi.fn(),
	getAgentSkillWorkflowAccess: vi.fn(),
	listSkillVersions: vi.fn(),
	getSkillVersion: vi.fn(),
}));
vi.mock('../composables/useAgentApi', () => ({
	createAgentSkill: (...args: unknown[]) => apiCreateSpy(...args),
	listAttachableSkills,
	getSkillDetail,
	getAgentSkillWorkflowAccess,
	listSkillVersions,
	getSkillVersion,
}));

const { showMessage, showError, trackImportedSkill } = vi.hoisted(() => ({
	showMessage: vi.fn(),
	showError: vi.fn(),
	trackImportedSkill: vi.fn(),
}));
const { confirmSpy } = vi.hoisted(() => ({ confirmSpy: vi.fn() }));
vi.mock('@/app/composables/useMessage', () => ({ useMessage: () => ({ confirm: confirmSpy }) }));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage, showError }),
}));

vi.mock('@/features/settings/context/components/SkillMoveDialog.vue', () => ({
	default: {
		name: 'SkillMoveDialog',
		props: [
			'open',
			'name',
			'currentScope',
			'scopeOptions',
			'usedBy',
			'blockedReasons',
			'keepAgentId',
		],
		emits: ['update:open', 'confirm'],
		template: `
			<div v-if="open" data-testid="skill-move-dialog">
				<span data-testid="skill-move-current-scope">{{ currentScope }}</span>
				<span data-testid="skill-move-name">{{ name }}</span>
				<button
					v-for="option in scopeOptions"
					:key="option.value"
					:data-testid="'skill-move-option-' + option.value"
					:data-target-project="option.target ? String(option.target.projectId) : undefined"
					@click="$emit('confirm', option.value)"
				>{{ option.label }}</button>
				<button data-testid="skill-move-cancel" @click="$emit('update:open', false)">Cancel</button>
				<span data-testid="skill-move-used-by">{{ usedBy ? usedBy.drafts.length + usedBy.pins.length : '' }}</span>
				<span data-testid="skill-move-keep-agent">{{ keepAgentId }}</span>
				<span data-testid="skill-move-blocked">{{ [...blockedReasons ?? []].map(([key]) => key).join(',') }}</span>
			</div>
		`,
	},
}));

vi.mock('@/features/shared/toolsConnection/ToolsConnectionModal.vue', () => ({
	default: {
		name: 'ToolsConnectionModal',
		props: {
			items: Array,
			emptyMessage: String,
			createAction: Object,
			categories: Array,
			categoryLabels: Object,
			hideEmptyCategories: Boolean,
			connectLabel: Function,
			connectAriaLabel: Function,
		},
		emits: ['connect', 'open-detail', 'create'],
		template: `
			<div data-testid="agent-skill-picker">
				<span data-testid="agent-skill-picker-tabs" :data-hide-empty="String(hideEmptyCategories)">{{ categories.join(',') }} {{ categoryLabels?.project }}</span>
				<button data-testid="agent-skill-picker-create" @click="$emit('create', 'all')">
					{{ createAction.label }}
				</button>
				<button
					v-for="category in categories"
					:key="category"
					:data-testid="'agent-skill-picker-create-' + category"
					@click="$emit('create', category)"
				/>
				<div v-if="items.length === 0" data-testid="agent-skill-picker-empty">{{ emptyMessage }}</div>
				<div v-for="item in items" :key="item.id" data-testid="agent-skill-picker-row">
					<button data-testid="agent-skill-picker-row-open" @click="$emit('open-detail', item)">{{ item.title }}</button>
					<span data-testid="agent-skill-picker-category">{{ item.category }}</span>
					<slot name="row-footer" :item="item" />
					<span v-if="item.disabled" data-testid="agent-skill-picker-disabled">{{ item.disabledReason }}</span>
					<span v-else-if="item.attached" data-testid="agent-skill-picker-added" />
					<button v-else data-testid="agent-skill-picker-add" :aria-label="connectAriaLabel?.(item)" @click="$emit('connect', item)">{{ connectLabel?.(item) }}</button>
				</div>
			</div>
		`,
	},
}));

const { resolveRoute } = vi.hoisted(() => ({
	resolveRoute: vi.fn(() => ({ href: '/settings/context/skills' })),
}));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ resolve: resolveRoute }),
}));

vi.mock('../composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({ trackImportedSkill }),
}));

const recommendedSkills = vi.hoisted(() => ({
	show: { value: false },
	trackExposure: vi.fn(),
	trackCardsShown: vi.fn(),
	trackSkillAdded: vi.fn(),
}));
vi.mock('@/experiments/recommendedSkills/useRecommendedSkillsExperiment', () => ({
	useRecommendedSkillsExperiment: () => ({
		showRecommendedSkills: recommendedSkills.show,
		trackExposure: recommendedSkills.trackExposure,
		trackCardsShown: recommendedSkills.trackCardsShown,
		trackSkillAdded: recommendedSkills.trackSkillAdded,
	}),
}));

const MODAL_NAME = 'AgentSkillModal';

type StubItem = {
	id: string;
	label: string;
	testId?: string;
	disabled?: boolean;
	checked?: boolean;
	checkbox?: boolean;
	icon?: { type: 'icon' | 'emoji'; value: string };
	children?: StubItem[];
};

/** Renders every item, submenu items included, as a button that selects it. */
const DropdownMenuStub = defineComponent({
	props: { items: { type: Array as PropType<StubItem[]>, default: () => [] } },
	emits: ['select'],
	computed: {
		flatItems(): StubItem[] {
			return this.items.flatMap((item) => [item, ...(item.children ?? [])]);
		},
	},
	template: `
		<div v-bind="$attrs">
			<slot name="trigger" />
			<button
				v-for="item in flatItems"
				:key="item.id"
				:data-testid="item.testId"
				:data-checked="item.checked ? 'true' : undefined"
				:data-item-icon="item.icon?.value"
				:disabled="item.disabled"
				@click="$emit('select', item.id)"
			>
				<slot name="item-label" :item="item" :ui="{}">{{ item.label }}</slot>
				<slot name="item-trailing" :item="item" :ui="{}" />
			</button>
		</div>
	`,
});

function renderModal({
	onConfirm = vi.fn(),
	onMove = vi.fn().mockResolvedValue({ moved: true }),
	onAttach = vi.fn().mockResolvedValue(undefined),
	skill,
	skillId,
	existingSkillNames,
	settings,
	realMenu = false,
	realEditor = false,
	...skillRefOptions
}: {
	onConfirm?: AgentSkillModalData['onConfirm'];
	onMove?: AgentSkillModalData['onMove'];
	skill?: AgentSkill;
	skillId?: string;
	existingSkillNames?: string[];
	realMenu?: boolean;
	realEditor?: boolean;
	/** Opens the modal as Settings > Context > Skills does: no agent, plus these fields. */
	settings?: Pick<
		AgentSkillModalData,
		| 'readOnly'
		| 'syncedFrom'
		| 'onStopSyncing'
		| 'scopeOptions'
		| 'initialScope'
		| 'projectType'
		| 'projectIcon'
		| 'scopeLockedReason'
		| 'getDefaultName'
		| 'availableToAssistant'
		| 'usedBy'
		| 'availableToMCP'
		| 'onDelete'
		| 'deleteDisabledReason'
		| 'initialVersionsOpen'
		| 'latestVersion'
		| 'initialStep'
		| 'initialMethod'
		| 'pickerTarget'
		| 'listSkills'
		| 'showOpenInHub'
		| 'onRemove'
		| 'removeLabel'
	>;
} & Pick<
	AgentSkillModalData,
	| 'skillRefsEnabled'
	| 'getAttachedSkills'
	| 'projectLabel'
	| 'canCreateInstanceSkills'
	| 'onAttach'
	| 'onRemove'
	| 'outdated'
	| 'onUseLatestVersion'
	| 'getDefaultName'
	| 'agentName'
	| 'latestVersion'
	| 'agentVersions'
	| 'onUseVersion'
	| 'onRefresh'
	| 'skillHash'
> = {}) {
	const renderComponent = createComponentRenderer(AgentSkillModal, {
		global: {
			stubs: {
				AgentModal: AgentModalTestStub,
				I18nT: {
					props: ['keypath'],
					template: '<span>{{ keypath }} <slot name="repo" /><slot name="source" /></span>',
				},
				MarkdownEditor: realEditor
					? false
					: {
							props: ['modelValue'],
							emits: ['update:modelValue'],
							template: `<textarea :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
						},
				N8nButton: {
					template:
						'<button v-bind="$attrs" :disabled="disabled"><slot name="icon" /><slot>{{ label }}</slot></button>',
					props: ['variant', 'disabled', 'label'],
				},
				N8nCallout: {
					template: '<div v-bind="$attrs"><slot /><slot name="trailingContent" /></div>',
				},
				N8nDropdownMenu: realMenu ? false : DropdownMenuStub,
				DropdownMenu: realMenu ? false : DropdownMenuStub,
				N8nIcon: { props: ['icon'], template: '<i :data-icon="icon" />' },
				N8nText: { template: '<span><slot /></span>' },
			},
		},
	});
	return renderComponent({
		props: {
			modalName: MODAL_NAME,
			data: {
				...(settings ?? { projectId: 'p1', agentId: 'a1' }),
				skill,
				skillId,
				existingSkillNames,
				onConfirm,
				onMove,
				onAttach,
				...skillRefOptions,
			},
		},
	});
}

/** A row of the design-system version list. The id of a row is its version number. */
function versionRow(version: number): HTMLElement {
	const row = document.querySelector<HTMLElement>(
		`[data-test-id="version-history-item"][data-version-id="${version}"]`,
	);
	if (!row) throw new Error(`No row for version ${version}`);
	return row;
}

async function findVersionRow(version: number) {
	return await waitFor(() => versionRow(version));
}

function versionCompare(version: number): HTMLElement {
	const compare = versionRow(version).querySelector<HTMLElement>(
		'[data-test-id="version-history-compare"]',
	);
	if (!compare) throw new Error(`No compare control for version ${version}`);
	return compare;
}

async function findVersionCompare(version: number) {
	return await waitFor(() => versionCompare(version));
}

// Every suite renders an open modal with fresh stores.
beforeEach(() => {
	recommendedSkills.show.value = false;
	vi.clearAllMocks();
	createTestingPinia({ stubActions: false });
	const uiStore = mockedStore(useUIStore);
	uiStore.openModal(MODAL_NAME);
	uiStore.closeModal = vi.fn();
});

const SAVED_SKILL: AgentSkill = {
	name: 'brand-voice',
	description: 'Write clear customer-facing copy.',
	instructions: 'Keep it short.',
};

const callableWorkflows = (ids: string[]) =>
	ids.map((id) => ({
		id,
		nodes: [{ type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, name: 'Start' }],
		activeVersionId: 'v1',
		settings: {},
	}));

describe('AgentSkillModal', () => {
	let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;

	beforeEach(() => {
		vi.clearAllMocks();
		createTestingPinia({ stubActions: false });
		uiStore = mockedStore(useUIStore);
		uiStore.openModal(MODAL_NAME);
		uiStore.closeModal = vi.fn();
	});

	it('uses the wider fit-content Agent modal width', () => {
		const { container } = renderModal();

		expect(container.querySelector('[data-testid="agent-skill-modal"]')).toHaveAttribute(
			'data-size',
			'fit',
		);
		expect(container.querySelector('[data-testid="agent-skill-modal"]')).not.toHaveAttribute(
			'data-body-flush',
			'true',
		);
	});

	it('does not call createAgentSkill when the user closes before saving', async () => {
		const onConfirm = vi.fn();
		const { container } = renderModal({ onConfirm });

		await fireEvent.click(
			container.querySelector('[data-testid="dialog-close-button"]') as Element,
		);

		expect(apiCreateSpy).not.toHaveBeenCalled();
		expect(onConfirm).not.toHaveBeenCalled();
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('shows the missing-content callout and blocks saving a skill without a body', async () => {
		const onConfirm = vi.fn();
		const { container } = renderModal({
			onConfirm,
			skillId: 'ghost',
			skill: { name: 'ghost', description: '', instructions: '' },
		});

		expect(
			container.querySelector('[data-testid="agent-skill-missing-content-callout"]'),
		).toBeInTheDocument();
		expect(getTitleInput(container)).toHaveValue('ghost');
		expect(container.querySelector('[data-testid="agent-modal-back"]')).not.toBeInTheDocument();
		expect(container.querySelector('[data-testid="agent-skill-upload"]')).not.toBeInTheDocument();

		await fireEvent.click(
			container.querySelector('[data-testid="agent-skill-create-save"]') as Element,
		);

		expect(onConfirm).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		expect(showMessage).not.toHaveBeenCalled();
	});

	it('starts with upload and discards manual changes on Back', async () => {
		const { container, getByTestId, queryByTestId } = renderModal();

		expect(getByTestId('agent-skill-upload')).toBeInTheDocument();
		expect(queryByTestId('agent-skill-viewer')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
		expect(container.querySelector('h2')).toHaveTextContent('agents.builder.skills.add');
		expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();

		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		expect(getTitleInput(container)).toHaveValue('New skill');
		await fireEvent.update(getTitleInput(container), 'Draft skill');
		await fireEvent.click(getByTestId('agent-skill-add-reference'));
		await fireEvent.update(getByTestId('agent-skill-reference-editor'), 'Draft reference');
		await fireEvent.click(getByTestId('agent-modal-back'));

		expect(getByTestId('agent-skill-upload')).toBeInTheDocument();
		expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		expect(getTitleInput(container)).toHaveValue('New skill');
		expect(
			queryByTestId('agent-skill-reference-nav-item-references-reference-md'),
		).not.toBeInTheDocument();
	});

	it('generates a unique title for a new manual skill', async () => {
		const { container, getByTestId } = renderModal({
			existingSkillNames: ['new skill', 'New skill 2'],
		});

		await fireEvent.click(getByTestId('agent-skill-add-manually'));

		expect(getTitleInput(container)).toHaveValue('New skill 3');
	});

	it('shows name errors under the name field after Save', async () => {
		const onConfirm = vi.fn();
		const { container, getByTestId, queryByTestId } = renderModal({
			onConfirm,
			skillId: 'skill-1',
			skill: { name: 'Research', description: 'Use for research', instructions: 'Research' },
			existingSkillNames: ['Other skill'],
		});

		await fireEvent.update(getTitleInput(container), ' other_SKILL ');
		expect(queryByTestId('agent-skill-name-error')).not.toBeInTheDocument();
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).not.toHaveBeenCalled();
		expect(getByTestId('agent-skill-name-error')).toHaveTextContent(
			'agents.builder.skills.validation.nameDuplicate',
		);

		await fireEvent.update(getTitleInput(container), '   ');
		expect(getByTestId('agent-skill-name-error')).toHaveTextContent(
			'agents.builder.skills.validation.nameRequired',
		);

		await fireEvent.update(getTitleInput(container), 'Updated skill');
		await fireEvent.click(getByTestId('agent-skill-create-save'));
		expect(onConfirm).toHaveBeenCalledWith({
			id: 'skill-1',
			skill: {
				name: 'Updated skill',
				description: 'Use for research',
				instructions: 'Research',
			},
		});
	});

	it('allows an attached skill to keep its own name when its content changes', async () => {
		getSkillDetail.mockResolvedValue(
			makeDetail({ id: 'tone', name: 'Tone', scope: 'project', canEdit: true }),
		);
		const onConfirm = vi.fn();
		const { getByTestId } = renderModal({
			skill: { name: 'Tone', description: 'Writing style', instructions: 'Be brief.' },
			skillId: 'tone',
			skillRefsEnabled: true,
			getAttachedSkills: () => [
				{ id: 'tone', name: 'Tone' },
				{ id: 'sql', name: 'SQL helper' },
			],
			onConfirm,
			onRemove: vi.fn(),
		});

		await flushPromises();
		await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Be brief and clear.');
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'tone',
				skill: expect.objectContaining({ name: 'Tone', instructions: 'Be brief and clear.' }),
			}),
		);
	});

	it('still rejects the name of another attached skill', async () => {
		getSkillDetail.mockResolvedValue(
			makeDetail({ id: 'tone', name: 'Tone', scope: 'project', canEdit: true }),
		);
		const onConfirm = vi.fn();
		const { container, getByTestId } = renderModal({
			skill: { name: 'Tone', description: 'Writing style', instructions: 'Be brief.' },
			skillId: 'tone',
			skillRefsEnabled: true,
			getAttachedSkills: () => [
				{ id: 'tone', name: 'Tone' },
				{ id: 'sql', name: 'SQL helper' },
			],
			onConfirm,
			onRemove: vi.fn(),
		});

		await flushPromises();
		await fireEvent.update(getTitleInput(container), 'sql_helper');
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).not.toHaveBeenCalled();
		expect(getByTestId('agent-skill-name-error')).toHaveTextContent(
			'agents.builder.skills.validation.nameDuplicate',
		);
	});

	it('shows the current names of mentioned workflows without a change to save', async () => {
		mockedStore(usePostHog).isVariantEnabled = vi.fn(
			(name: string, variant: string) =>
				name === '152_workflows_in_skills' && variant === 'variant',
		);
		mockedStore(useWorkflowsListStore).searchWorkflows = vi
			.fn()
			.mockResolvedValue([{ id: 'wf1', name: 'Weekly report' }]);
		const { getByTestId } = renderModal({
			skillId: 'skill-1',
			skill: {
				name: 'Report',
				description: 'Send the report',
				instructions: 'Run [Old name](n8n://workflow/wf1).',
			},
		});

		await waitFor(() =>
			expect(getByTestId('agent-skill-instructions-editor')).toHaveValue(
				'Run [Weekly report](n8n://workflow/wf1).',
			),
		);
		expect(getByTestId('agent-skill-create-save')).toBeDisabled();
	});

	it('adds a workflow from the sidebar on a new line at the end of SKILL.md', async () => {
		mockedStore(usePostHog).isVariantEnabled = vi.fn(
			(name: string, variant: string) =>
				name === '152_workflows_in_skills' && variant === 'variant',
		);
		mockedStore(useWorkflowsListStore).searchWorkflows = vi
			.fn()
			.mockResolvedValue([{ id: 'wf2', name: 'Archive' }]);
		const { getByTestId } = renderModal({
			realMenu: true,
			skillId: 'skill-1',
			skill: { name: 'Report', description: 'Send the report', instructions: 'Run it.\n' },
		});

		await userEvent.click(getByTestId('skill-workflow-mention-button'));
		await userEvent.click(await screen.findByRole('menuitem', { name: /Archive/ }));

		expect(getByTestId('agent-skill-instructions-editor')).toHaveValue(
			'Run it.\n\n[Archive](n8n://workflow/wf2)',
		);
		expect(getByTestId('agent-skill-workflow-item')).toHaveTextContent('Archive');
	});

	it('adds a workflow from the sidebar to the open reference file', async () => {
		mockedStore(usePostHog).isVariantEnabled = vi.fn(
			(name: string, variant: string) =>
				name === '152_workflows_in_skills' && variant === 'variant',
		);
		mockedStore(useWorkflowsListStore).searchWorkflows = vi
			.fn()
			.mockResolvedValue([{ id: 'wf2', name: 'Archive' }]);
		const { getByTestId } = renderModal({
			realMenu: true,
			skillId: 'skill-1',
			skill: {
				name: 'Report',
				description: 'Send the report',
				instructions: 'Run it.',
				references: [{ path: 'references/steps.md', content: 'Step one.' }],
			},
		});

		await userEvent.click(getByTestId('agent-skill-reference-nav-item-references-steps-md'));
		await userEvent.click(getByTestId('skill-workflow-mention-button'));
		await userEvent.click(await screen.findByRole('menuitem', { name: /Archive/ }));

		expect(getByTestId('agent-skill-reference-editor')).toHaveValue(
			'Step one.\n\n[Archive](n8n://workflow/wf2)',
		);
		await userEvent.click(getByTestId('agent-skill-file-nav-item'));
		expect(getByTestId('agent-skill-instructions-editor')).toHaveValue('Run it.');
	});

	it('scrolls to the newly added workflow when adding from the sidebar', async () => {
		const originalScrollIntoView = Element.prototype.scrollIntoView;
		const scrolledTargets: Element[] = [];
		Element.prototype.scrollIntoView = function (this: Element) {
			scrolledTargets.push(this);
		};

		try {
			mockedStore(usePostHog).isVariantEnabled = vi.fn(
				(name: string, variant: string) =>
					name === '152_workflows_in_skills' && variant === 'variant',
			);
			mockedStore(useWorkflowsListStore).searchWorkflows = vi
				.fn()
				.mockResolvedValue([{ id: 'wf2', name: 'Archive' }]);
			const { getByTestId } = renderModal({
				realMenu: true,
				realEditor: true,
				skillId: 'skill-1',
				skill: {
					name: 'Report',
					description: 'Send the report',
					instructions: 'Line 1\n\nLine 2\n\nLine 3',
				},
			});

			await userEvent.click(getByTestId('skill-workflow-mention-button'));
			await userEvent.click(await screen.findByRole('menuitem', { name: /Archive/ }));

			await waitFor(() => {
				expect(scrolledTargets.at(-1)?.getAttribute('href')).toBe('n8n://workflow/wf2');
			});
		} finally {
			Element.prototype.scrollIntoView = originalScrollIntoView;
		}
	});

	it('scrolls to the newly added workflow inside an open markdown reference file', async () => {
		const originalScrollIntoView = Element.prototype.scrollIntoView;
		const scrolledTargets: Element[] = [];
		Element.prototype.scrollIntoView = function (this: Element) {
			scrolledTargets.push(this);
		};

		try {
			mockedStore(usePostHog).isVariantEnabled = vi.fn(
				(name: string, variant: string) =>
					name === '152_workflows_in_skills' && variant === 'variant',
			);
			mockedStore(useWorkflowsListStore).searchWorkflows = vi
				.fn()
				.mockResolvedValue([{ id: 'wf2', name: 'Archive' }]);
			const { getByTestId } = renderModal({
				realMenu: true,
				realEditor: true,
				skillId: 'skill-1',
				skill: {
					name: 'Report',
					description: 'Send the report',
					instructions: 'Run it.',
					references: [{ path: 'references/steps.md', content: 'Step one.' }],
				},
			});

			await userEvent.click(getByTestId('agent-skill-reference-nav-item-references-steps-md'));
			await userEvent.click(getByTestId('skill-workflow-mention-button'));
			await userEvent.click(await screen.findByRole('menuitem', { name: /Archive/ }));

			await waitFor(() => {
				expect(scrolledTargets.at(-1)?.getAttribute('href')).toBe('n8n://workflow/wf2');
			});
		} finally {
			Element.prototype.scrollIntoView = originalScrollIntoView;
		}
	});

	it('switches to SKILL.md and scrolls to the workflow when adding while a non-markdown file is open', async () => {
		const originalScrollIntoView = Element.prototype.scrollIntoView;
		const scrolledTargets: Element[] = [];
		Element.prototype.scrollIntoView = function (this: Element) {
			scrolledTargets.push(this);
		};

		try {
			mockedStore(usePostHog).isVariantEnabled = vi.fn(
				(name: string, variant: string) =>
					name === '152_workflows_in_skills' && variant === 'variant',
			);
			mockedStore(useWorkflowsListStore).searchWorkflows = vi
				.fn()
				.mockResolvedValue([{ id: 'wf2', name: 'Archive' }]);
			const { getByTestId } = renderModal({
				realMenu: true,
				realEditor: true,
				skillId: 'skill-1',
				skill: {
					name: 'Report',
					description: 'Send the report',
					instructions: 'Run it.',
					references: [{ path: 'scripts/run.py', content: 'print(1)' }],
				},
			});

			await userEvent.click(getByTestId('agent-skill-reference-nav-item-scripts-run-py'));
			await userEvent.click(getByTestId('skill-workflow-mention-button'));
			await userEvent.click(await screen.findByRole('menuitem', { name: /Archive/ }));

			await waitFor(() => {
				expect(scrolledTargets.at(-1)?.getAttribute('href')).toBe('n8n://workflow/wf2');
			});
		} finally {
			Element.prototype.scrollIntoView = originalScrollIntoView;
		}
	});

	// The Agent Skills format allows descriptions of up to 1024 characters.
	it.each([
		{ length: 1024, saved: true },
		{ length: 1025, saved: false },
	])('saves a description of $length characters → $saved', async ({ length, saved }) => {
		const onConfirm = vi.fn();
		const { getByTestId } = renderModal({
			onConfirm,
			skillId: 'skill-1',
			skill: { name: 'Research', description: 'Use for research', instructions: 'Research' },
		});

		await fireEvent.update(
			getByTestId('agent-skill-description-input').querySelector('input')!,
			'x'.repeat(length),
		);
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledTimes(saved ? 1 : 0);
	});

	it('explains why overlong instructions cannot be saved', async () => {
		const onConfirm = vi.fn();
		const { container } = renderModal({
			onConfirm,
			skill: {
				name: 'Research',
				description: 'Use for research',
				instructions: 'x'.repeat(AGENT_SKILL_INSTRUCTIONS_MAX_LENGTH + 1),
			},
		});

		await fireEvent.click(
			container.querySelector('[data-testid="agent-skill-create-save"]') as Element,
		);

		expect(onConfirm).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		expect(showMessage).not.toHaveBeenCalled();
		expect(container.querySelector('[data-testid="agent-skill-viewer"]')).toHaveTextContent(
			'agents.builder.skills.validation.instructionsMaxLength',
		);
	});

	it('adds and removes references from the file navigation', async () => {
		const { container } = renderModal({
			skill: {
				name: 'Research',
				description: 'Use for research',
				instructions: 'Main body',
			},
		});

		const addReferenceButton = container.querySelector('[data-testid="agent-skill-add-reference"]');
		expect(addReferenceButton).toBeInTheDocument();

		await fireEvent.click(addReferenceButton as Element);

		expect(
			container.querySelector(
				'[data-testid="agent-skill-reference-nav-item-references-reference-md"]',
			),
		).toHaveTextContent('reference.md');
		expect(
			container.querySelector('[data-testid="agent-skill-reference-name-input"] input'),
		).toHaveValue('reference');

		await fireEvent.click(
			container.querySelector(
				'[data-testid="agent-skill-reference-nav-item-references-reference-md-remove"]',
			) as Element,
		);

		expect(
			container.querySelector(
				'[data-testid="agent-skill-reference-nav-item-references-reference-md"]',
			),
		).not.toBeInTheDocument();
		expect(
			container.querySelector('[data-testid="agent-skill-instructions-editor"]'),
		).toBeInTheDocument();
	});

	it('does not add more than the maximum number of references', async () => {
		const { container } = renderModal({
			skill: {
				name: 'Research',
				description: 'Use for research',
				instructions: 'Main body',
				references: makeReferences(AGENT_SKILL_REFERENCE_MAX_COUNT),
			},
		});

		const addReferenceButton = container.querySelector(
			'[data-testid="agent-skill-add-reference"]',
		) as HTMLButtonElement;

		expect(addReferenceButton).toBeDisabled();
		await fireEvent.click(addReferenceButton);

		expect(
			container.querySelector(
				`[data-testid="agent-skill-reference-nav-item-references-reference-${AGENT_SKILL_REFERENCE_MAX_COUNT + 1}-md"]`,
			),
		).not.toBeInTheDocument();
		expect(
			container.querySelector('[data-testid="agent-skill-instructions-editor"]'),
		).toBeInTheDocument();
	});

	it('opens the editor after import and saves only when confirmed', async () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const onConfirm = vi.fn();
		const { getByTestId, queryByTestId } = renderModal({ onConfirm });
		const file = new File(
			['---\nname: Research\ndescription: Use for research\n---\nMain instructions'],
			'SKILL.md',
		);

		await fireEvent.change(getByTestId('agent-skill-skill-md-file-input'), {
			target: { files: [file] },
		});
		await waitFor(() => expect(getByTestId('agent-skill-viewer')).toBeInTheDocument());
		expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue('Research');

		expect(trackImportedSkill).toHaveBeenCalledWith({
			agentId: 'a1',
			source: 'skill_file',
			status: 'success',
			referenceCount: 0,
		});
		expect(queryByTestId('agent-skill-upload')).not.toBeInTheDocument();
		expect(queryByTestId('agent-modal-back')).not.toBeInTheDocument();
		expect(onConfirm).not.toHaveBeenCalled();
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith({
			id: undefined,
			skill: {
				name: 'Research',
				description: 'Use for research',
				instructions: 'Main instructions',
			},
			method: 'upload',
			telemetry: expect.objectContaining({
				navigation_source: 'agent_picker',
				add_entry_point: 'agent_picker',
			}),
		});
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('validates a manual skill and saves its edited reference', async () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const onConfirm = vi.fn();
		const { getByTestId } = renderModal({ onConfirm });
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		await fireEvent.click(getByTestId('agent-skill-create-save'));
		expect(onConfirm).not.toHaveBeenCalled();

		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			' Research ',
		);
		await fireEvent.update(
			getByTestId('agent-skill-description-input').querySelector('input')!,
			'Use for research',
		);
		await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Read the guide');
		await fireEvent.click(getByTestId('agent-skill-add-reference'));

		await fireEvent.update(
			getByTestId('agent-skill-reference-name-input').querySelector('input')!,
			'guide',
		);
		await fireEvent.update(getByTestId('agent-skill-reference-editor'), '# Guide');
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith({
			id: undefined,
			skill: {
				name: 'Research',
				description: 'Use for research',
				instructions: 'Read the guide',
				references: [{ path: 'references/guide.md', content: '# Guide' }],
			},
			method: 'manual',
			telemetry: expect.objectContaining({
				navigation_source: 'agent_picker',
				add_entry_point: 'agent_picker',
			}),
		});
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('saves a skill with an empty supporting file', async () => {
		const onConfirm = vi.fn();
		const { getByTestId, queryByTestId } = renderModal({ onConfirm });
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			'Research',
		);
		await fireEvent.update(
			getByTestId('agent-skill-description-input').querySelector('input')!,
			'Use for research',
		);
		await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Read the guide');
		await fireEvent.click(getByTestId('agent-skill-add-reference'));
		await fireEvent.click(getByTestId('agent-skill-file-nav-item'));
		expect(queryByTestId('agent-skill-reference-editor')).not.toBeInTheDocument();

		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				skill: expect.objectContaining({
					references: [{ path: 'references/reference.md', content: '' }],
				}),
			}),
		);
	});

	it('opens a reference that is too long on a blocked save, marks it, and names it', async () => {
		const onConfirm = vi.fn();
		const { getByTestId, getByText } = renderModal({ onConfirm });
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			'Research',
		);
		await fireEvent.update(
			getByTestId('agent-skill-description-input').querySelector('input')!,
			'Use for research',
		);
		await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Read the guide');
		await fireEvent.click(getByTestId('agent-skill-add-reference'));
		await fireEvent.update(
			getByTestId('agent-skill-reference-editor'),
			'x'.repeat(AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH + 1),
		);
		await fireEvent.click(getByTestId('agent-skill-file-nav-item'));

		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).not.toHaveBeenCalled();
		expect(getByTestId('agent-skill-reference-editor')).toBeInTheDocument();
		expect(getByText(/agents\.builder\.skills\.references\.contentMaxLength/)).toBeInTheDocument();
		expect(
			getByTestId('agent-skill-reference-nav-item-references-reference-md-invalid'),
		).toBeInTheDocument();

		await fireEvent.click(getByTestId('agent-skill-file-nav-item'));
		expect(getByTestId('agent-skill-references-error')).toHaveTextContent(
			'agents.builder.skills.references.tooLongFile references/reference.md',
		);
	});

	it('opens SKILL.md on a blocked save when its fields are missing and a reference is open', async () => {
		const onConfirm = vi.fn();
		const { getByTestId, queryByTestId } = renderModal({ onConfirm });
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			'Research',
		);
		await fireEvent.click(getByTestId('agent-skill-add-reference'));
		await fireEvent.update(getByTestId('agent-skill-reference-editor'), '# Guide');

		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).not.toHaveBeenCalled();
		expect(queryByTestId('agent-skill-reference-editor')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-description-input')).toBeInTheDocument();
	});

	it('focuses the name when a new skill is started by hand', async () => {
		const { getByTestId } = renderModal();

		await fireEvent.click(getByTestId('agent-skill-add-manually'));

		await waitFor(() =>
			expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveFocus(),
		);
	});

	it('offers to remove an inline skill of an agent without skill refs', async () => {
		const onRemove = vi.fn();
		const { getByTestId } = renderModal({
			skill: SAVED_SKILL,
			skillId: 's1',
			skillRefsEnabled: false,
			onRemove,
		});

		expect(getByTestId('agent-skill-remove')).toHaveTextContent('agents.builder.skills.remove');
		await fireEvent.click(getByTestId('agent-skill-remove'));

		expect(onRemove).toHaveBeenCalledWith('s1');
	});

	it('stays open with the edits and the name error when the save is refused', async () => {
		const onConfirm = vi.fn().mockResolvedValue({ saved: false, nameError: 'Name taken' });
		const { getByTestId, queryByTestId } = renderModal({
			onConfirm,
			skill: SAVED_SKILL,
			skillId: 's1',
		});
		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			'Summarize',
		);

		await fireEvent.click(getByTestId('agent-skill-create-save'));

		await waitFor(() =>
			expect(getByTestId('agent-skill-name-error')).toHaveTextContent('Name taken'),
		);
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue('Summarize');
		expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveFocus();

		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			'Condense',
		);
		expect(queryByTestId('agent-skill-name-error')).not.toBeInTheDocument();
	});

	it('locks the editor while the save is pending', async () => {
		let finish: (value?: undefined) => void = () => {};
		const onConfirm = vi.fn(
			async () => await new Promise<undefined>((resolve) => (finish = resolve)),
		);
		const { getByTestId, queryByTestId } = renderModal({
			onConfirm,
			skill: SAVED_SKILL,
			skillId: 's1',
		});
		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			'Summarize',
		);

		await fireEvent.click(getByTestId('agent-skill-create-save'));

		await waitFor(() =>
			expect(getByTestId('agent-skill-name-input').querySelector('input')!).toBeDisabled(),
		);
		expect(queryByTestId('agent-skill-add-reference')).not.toBeInTheDocument();
		finish();
		await waitFor(() => expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME));
	});

	it('clears a refused name when the user goes back and starts again', async () => {
		const onConfirm = vi.fn().mockResolvedValue({ saved: false, nameError: 'Name taken' });
		const { getByTestId, queryByTestId } = renderModal({ onConfirm });
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		await fireEvent.update(
			getByTestId('agent-skill-description-input').querySelector('input')!,
			'Use for research',
		);
		await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Read the guide');
		await fireEvent.click(getByTestId('agent-skill-create-save'));
		await waitFor(() => expect(getByTestId('agent-skill-name-error')).toBeInTheDocument());

		await fireEvent.click(getByTestId('agent-modal-back'));
		await fireEvent.click(getByTestId('agent-skill-add-manually'));

		expect(queryByTestId('agent-skill-name-error')).not.toBeInTheDocument();
	});

	it('stays open when the save fails, and closes once it succeeds', async () => {
		const onConfirm = vi
			.fn()
			.mockRejectedValueOnce(new Error('Network down'))
			.mockResolvedValueOnce(undefined);
		const { getByTestId } = renderModal({ onConfirm, skill: SAVED_SKILL, skillId: 's1' });
		await fireEvent.update(
			getByTestId('agent-skill-name-input').querySelector('input')!,
			'Summarize',
		);

		await fireEvent.click(getByTestId('agent-skill-create-save'));
		await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
		expect(uiStore.closeModal).not.toHaveBeenCalled();

		await fireEvent.click(getByTestId('agent-skill-create-save'));
		await waitFor(() => expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME));
	});

	it('creates a skill on the agent without the picker or the skills API for an inline agent', async () => {
		const onConfirm = vi.fn();
		const { container, getByTestId, queryByTestId } = renderModal({
			skillRefsEnabled: false,
			onAttach: vi.fn(),
			onConfirm,
		});

		expect(queryByTestId('agent-skill-picker')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-upload')).toBeInTheDocument();
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		expect(queryByTestId('agent-skill-scope-badge')).not.toBeInTheDocument();
		await fireEvent.update(getTitleInput(container), 'Research');
		await fireEvent.update(
			getByTestId('agent-skill-description-input').querySelector('input')!,
			'Use for research',
		);
		await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Read the guide');
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith(
			expect.not.objectContaining({ availableTo: expect.anything() }),
		);
		expect(listAttachableSkills).not.toHaveBeenCalled();
		expect(getSkillDetail).not.toHaveBeenCalled();
	});

	describe('with the skills module', () => {
		const projectSkill = makeListItem({ id: 'tone', name: 'Support tone', scope: 'project' });
		const instanceSkill = makeListItem({ id: 'sql', name: 'SQL helper', scope: 'instance' });
		const similarSkill = makeListItem({ id: 'voice', name: 'brand-voice', scope: 'instance' });
		const secondProjectSkill = makeListItem({ id: 'notes', name: 'Call notes', scope: 'project' });

		it('lists attachable skills in project and global tabs and attaches one without closing', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill, secondProjectSkill, instanceSkill]);
			const onAttach = vi.fn().mockResolvedValue(undefined);
			const { findAllByTestId, getAllByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				projectLabel: 'Marketing',
				onAttach,
			});

			expect(listAttachableSkills).toHaveBeenCalledWith(expect.anything(), 'a1');
			expect(await findAllByTestId('agent-skill-picker-row')).toHaveLength(3);
			const picker = getByTestId('agent-skill-picker');
			expect(getAllByTestId('agent-skill-picker-category').map((node) => node.textContent)).toEqual(
				['project', 'project', 'global'],
			);
			expect(queryByTestId('agent-skill-upload')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();

			await fireEvent.click(getAllByTestId('agent-skill-picker-add')[2]);

			expect(onAttach).toHaveBeenCalledWith(instanceSkill);
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(picker).toBeVisible();
		});

		it('labels the add action and hides empty tabs', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill, instanceSkill]);
			const { findAllByTestId, getByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
				getAttachedSkills: () => [{ id: instanceSkill.id, name: instanceSkill.name }],
			});

			const [toAdd] = await findAllByTestId('agent-skill-picker-add');
			expect(toAdd).toHaveTextContent('agents.builder.skills.picker.add');
			expect(toAdd).toHaveAttribute(
				'aria-label',
				'agents.builder.skills.picker.addAriaLabel Support tone',
			);
			expect(getByTestId('agent-skill-picker-tabs')).toHaveAttribute('data-hide-empty', 'true');
		});

		describe('recommended skills', () => {
			beforeEach(() => {
				recommendedSkills.show.value = true;
			});

			afterEach(() => {
				recommendedSkills.show.value = false;
			});

			it('lists the recommended skills in their own tab and tracks the exposure', async () => {
				listAttachableSkills.mockResolvedValue([projectSkill]);
				const { getAllByTestId, getByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
				});

				await waitFor(() => expect(getAllByTestId('agent-skill-picker-row')).toHaveLength(4));
				expect(getByTestId('agent-skill-picker-tabs')).toHaveTextContent(
					'all,project,global,recommended',
				);
				expect(
					getAllByTestId('agent-skill-picker-category').map((node) => node.textContent),
				).toEqual(['project', 'recommended', 'recommended', 'recommended']);
				const addButtons = getAllByTestId('agent-skill-picker-add');
				expect(addButtons[0]).toHaveTextContent('agents.builder.skills.picker.add');
				expect(addButtons[1]).toHaveTextContent('experiments.recommendedSkills.use');
				expect(addButtons[1]).toHaveAttribute(
					'aria-label',
					'experiments.recommendedSkills.useAriaLabel humanizer',
				);
				expect(recommendedSkills.trackExposure).not.toHaveBeenCalled();
				expect(recommendedSkills.trackCardsShown).toHaveBeenCalledExactlyOnceWith(
					'agent_skill_modal',
				);
			});

			it('shows the source of each recommended skill in the picker', async () => {
				listAttachableSkills.mockResolvedValue([projectSkill]);
				const { getAllByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
				});

				await waitFor(() => {
					const sources = getAllByTestId('agent-skill-picker-row').flatMap((row) => {
						const link = row.querySelector('[data-test-id="recommended-skill-source-link"]');
						if (!link) return [];
						return [
							{
								skill: within(row).getByTestId('agent-skill-picker-row-open').textContent,
								label: link.textContent?.trim(),
								href: link.getAttribute('href'),
								target: link.getAttribute('target'),
							},
						];
					});
					expect(sources).toEqual([
						{
							skill: 'humanizer',
							label: 'blader/humanizer',
							href: 'https://github.com/blader/humanizer',
							target: '_blank',
						},
						{
							skill: 'cold-email',
							label: 'coreyhaines31/marketingskills',
							href: 'https://github.com/coreyhaines31/marketingskills/tree/main/skills/cold-email',
							target: '_blank',
						},
						{
							skill: 'research',
							label: 'mattpocock/skills',
							href: 'https://github.com/mattpocock/skills/tree/main/skills/engineering/research',
							target: '_blank',
						},
					]);
				});
			});

			it('refuses a recommended skill with the name of an attached skill', async () => {
				listAttachableSkills.mockResolvedValue([]);
				const humanizer = RECOMMENDED_SKILLS.find(({ id }) => id === 'humanizer')!;
				const humanizerLoad = vi.spyOn(humanizer, 'load');
				const { findAllByTestId, getByTestId } = renderModal({
					skillRefsEnabled: true,
					getAttachedSkills: () => [{ id: 'mine', name: 'Humanizer' }],
					onAttach: vi.fn(),
				});

				await fireEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[0]);

				expect(getByTestId('agent-skill-picker-disabled')).toHaveTextContent(
					'agents.builder.skills.picker.similarName',
				);
				expect(humanizerLoad).not.toHaveBeenCalled();
				expect(getByTestId('agent-skill-picker')).toBeVisible();
			});

			it('shows no recommended tab in the control group', async () => {
				recommendedSkills.show.value = false;
				listAttachableSkills.mockResolvedValue([projectSkill]);
				const { findAllByTestId, getByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
				});

				expect(await findAllByTestId('agent-skill-picker-row')).toHaveLength(1);
				expect(getByTestId('agent-skill-picker-tabs')).toHaveTextContent('all,project,global');
				expect(recommendedSkills.trackExposure).not.toHaveBeenCalled();
				expect(recommendedSkills.trackCardsShown).not.toHaveBeenCalled();
			});

			it.each(['agent-skill-picker-row-open', 'agent-skill-picker-add'])(
				'fills the create form from a recommended skill with %s and reports the save',
				async (testId) => {
					listAttachableSkills.mockResolvedValue([]);
					const onConfirm = vi.fn();
					const { findAllByTestId, getByTestId } = renderModal({
						skillRefsEnabled: true,
						onAttach: vi.fn(),
						onConfirm,
					});

					await fireEvent.click((await findAllByTestId(testId))[1]);

					await waitFor(() =>
						expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue(
							'cold-email',
						),
					);
					expect(getSkillDetail).not.toHaveBeenCalled();
					await fireEvent.click(getByTestId('agent-skill-create-save'));

					await waitFor(() =>
						expect(onConfirm).toHaveBeenCalledWith(
							expect.objectContaining({
								id: undefined,
								method: 'manual',
								skill: expect.objectContaining({
									name: 'cold-email',
									references: expect.arrayContaining([
										expect.objectContaining({ path: 'references/frameworks.md' }),
									]),
								}),
							}),
						),
					);
					expect(recommendedSkills.trackSkillAdded).toHaveBeenCalledWith(
						'cold-email',
						undefined,
						'agent_skill_modal',
					);
				},
			);

			it('reports the created skill id of a recommended skill so a delete can clear it', async () => {
				listAttachableSkills.mockResolvedValue([]);
				const onConfirm = vi.fn().mockResolvedValue({ saved: true, skillId: 'skill-new' });
				const { findAllByTestId, getByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
					onConfirm,
				});

				await fireEvent.click((await findAllByTestId('agent-skill-picker-add'))[1]);
				await waitFor(() =>
					expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue(
						'cold-email',
					),
				);
				await fireEvent.click(getByTestId('agent-skill-create-save'));

				await waitFor(() =>
					expect(recommendedSkills.trackSkillAdded).toHaveBeenCalledWith(
						'cold-email',
						'skill-new',
						'agent_skill_modal',
					),
				);
				expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
			});

			it('loads one recommended skill at a time', async () => {
				listAttachableSkills.mockResolvedValue([]);
				const humanizer = RECOMMENDED_SKILLS.find(({ id }) => id === 'humanizer')!;
				const research = RECOMMENDED_SKILLS.find(({ id }) => id === 'research')!;
				const loaded = await humanizer.load();
				const pending = Promise.withResolvers<AgentSkill>();
				vi.spyOn(humanizer, 'load').mockReturnValueOnce(pending.promise);
				const researchLoad = vi.spyOn(research, 'load');
				const { findAllByTestId, getAllByTestId, getByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
				});

				await fireEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[0]);
				await fireEvent.click(getAllByTestId('agent-skill-picker-row-open')[2]);
				pending.resolve(loaded);

				await waitFor(() =>
					expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue(
						'humanizer',
					),
				);
				expect(researchLoad).not.toHaveBeenCalled();
			});

			it('keeps a manual draft when a recommended skill loads after the user leaves the picker', async () => {
				listAttachableSkills.mockResolvedValue([]);
				const humanizer = RECOMMENDED_SKILLS.find(({ id }) => id === 'humanizer')!;
				const loaded = await humanizer.load();
				const pending = Promise.withResolvers<AgentSkill>();
				vi.spyOn(humanizer, 'load').mockReturnValueOnce(pending.promise);
				const { findAllByTestId, getByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
				});

				await fireEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[0]);
				await fireEvent.click(getByTestId('agent-skill-picker-create'));
				await fireEvent.click(getByTestId('agent-skill-add-manually'));
				const nameInput = getByTestId('agent-skill-name-input').querySelector('input')!;
				await fireEvent.update(nameInput, 'my-draft');
				pending.resolve(loaded);
				await pending.promise;
				await flushPromises();

				expect(nameInput).toHaveValue('my-draft');
			});

			it('shows an error and stays on the picker when a recommended skill does not load', async () => {
				listAttachableSkills.mockResolvedValue([]);
				const error = new Error('Failed to fetch dynamically imported module');
				const research = RECOMMENDED_SKILLS.find(({ id }) => id === 'research')!;
				vi.spyOn(research, 'load').mockRejectedValueOnce(error);
				const { findAllByTestId, getByTestId, queryByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
				});

				await fireEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[2]);

				await waitFor(() =>
					expect(showError).toHaveBeenCalledWith(error, 'experiments.recommendedSkills.loadError'),
				);
				expect(getByTestId('agent-skill-picker')).toBeVisible();
				expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
			});

			it('reports no added skill when the save is refused', async () => {
				listAttachableSkills.mockResolvedValue([]);
				const onConfirm = vi.fn().mockResolvedValue({ saved: false });
				const { findAllByTestId, getByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
					onConfirm,
				});

				await fireEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[0]);
				await waitFor(() =>
					expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue(
						'humanizer',
					),
				);
				await fireEvent.click(getByTestId('agent-skill-create-save'));

				await waitFor(() => expect(onConfirm).toHaveBeenCalled());
				expect(recommendedSkills.trackSkillAdded).not.toHaveBeenCalled();
			});

			it('reports no recommended skills without the picker', () => {
				renderModal({ settings: { scopeOptions: [] } });

				expect(recommendedSkills.trackCardsShown).not.toHaveBeenCalled();
			});
		});

		it('names the project tab after the project of the agent', async () => {
			listAttachableSkills.mockResolvedValue([]);
			const { getByTestId } = renderModal({
				skillRefsEnabled: true,
				projectLabel: 'Marketing',
				onAttach: vi.fn(),
			});

			expect(getByTestId('agent-skill-picker-tabs')).toHaveTextContent(
				'all,project,global Marketing',
			);
		});

		it('shows a skill as attached while it attaches', async () => {
			listAttachableSkills.mockResolvedValue([instanceSkill]);
			let finishAttach = () => {};
			const onAttach = vi.fn(
				async () => await new Promise<void>((resolve) => (finishAttach = resolve)),
			);
			const { findByTestId } = renderModal({ skillRefsEnabled: true, onAttach });

			await fireEvent.click(await findByTestId('agent-skill-picker-add'));

			expect(await findByTestId('agent-skill-picker-added')).toBeInTheDocument();
			finishAttach();
			expect(await findByTestId('agent-skill-picker-add')).toBeInTheDocument();
		});

		it('shows an attached skill as added and refuses names that are hard to tell apart', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill, similarSkill]);
			const { findAllByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				getAttachedSkills: () => [
					{ id: 'tone', name: 'Support tone' },
					{ id: 'other', name: 'Brand voice' },
				],
				onAttach: vi.fn(),
			});

			expect(await findAllByTestId('agent-skill-picker-row')).toHaveLength(2);
			expect(getByTestId('agent-skill-picker-disabled')).toHaveTextContent(
				'agents.builder.skills.picker.similarName',
			);
			expect(getByTestId('agent-skill-picker-added')).toBeInTheDocument();
			expect(queryByTestId('agent-skill-picker-add')).not.toBeInTheDocument();
		});

		it('shows an empty message when no skill can be attached', async () => {
			listAttachableSkills.mockResolvedValue([]);
			const { findByTestId } = renderModal({ skillRefsEnabled: true, onAttach: vi.fn() });

			await waitFor(async () =>
				expect(await findByTestId('agent-skill-picker-empty')).toHaveTextContent(
					'agents.builder.skills.picker.empty',
				),
			);
		});

		it('links to the skills settings page from the picker, in a new tab', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			const open = vi.spyOn(window, 'open').mockReturnValue(null);
			const { getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
			});

			expect(getByTestId('agent-skill-picker-manage')).toHaveTextContent(
				'agents.builder.skills.picker.manage',
			);
			// The picker step has no Cancel and no Save.
			expect(queryByTestId('agent-modal-cancel')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();

			await fireEvent.click(getByTestId('agent-skill-picker-manage'));

			expect(resolveRoute).toHaveBeenCalledWith({
				name: VIEWS.SETTINGS_CONTEXT_SKILLS,
				query: { skillsFrom: 'agent_picker_manage' },
			});
			expect(open).toHaveBeenCalledWith('/settings/context/skills', '_blank', 'noopener');
			open.mockRestore();
		});

		function enableCatalog(discovery = true) {
			listAttachableSkills.mockResolvedValue([]);
			mockedStore(useProjectsStore).myProjects = [
				{ id: 'team-1', type: 'team', scopes: ['projectSkill:read', 'projectSkill:create'] },
			] as ProjectListItem[];
			recommendedSkills.show.value = true;
			mockedStore(usePostHog).getVariant.mockImplementation((flag) =>
				discovery && flag === SKILLS_DISCOVER_EXPERIMENT.name ? 'variant' : undefined,
			);
			mockedStore(useSettingsStore).moduleSettings.skills = {
				skillSyncEnabled: true,
				skillSyncManagedByEnv: false,
			};
		}

		it('offers discovery alongside the three recommendations when Skill Sync is enabled', async () => {
			enableCatalog();
			resolveRoute.mockReturnValueOnce({ href: '/settings/context/skills?view=discover' });
			const open = vi.spyOn(window, 'open').mockReturnValue(null);
			const view = renderModal({ skillRefsEnabled: true, onAttach: vi.fn() });
			await fireEvent.click(view.getByTestId('agent-skill-picker-discover'));
			expect(resolveRoute).toHaveBeenCalledWith({
				name: VIEWS.SETTINGS_CONTEXT_SKILLS,
				query: { skillsFrom: 'agent_picker_discover', view: 'discover' },
			});
			expect(open).toHaveBeenCalledWith(
				'/settings/context/skills?view=discover',
				'_blank',
				'noopener',
			);
			for (const recommended of RECOMMENDED_SKILLS) {
				expect(view.getByText(recommended.name)).toBeVisible();
			}
			expect(recommendedSkills.trackCardsShown).toHaveBeenCalledExactlyOnceWith(
				'agent_skill_modal',
			);
			open.mockRestore();
			recommendedSkills.show.value = false;
		});

		it('links to Discover without showing recommended skills', () => {
			enableCatalog();
			recommendedSkills.show.value = false;
			const view = renderModal({ skillRefsEnabled: true, onAttach: vi.fn() });
			expect(view.getByTestId('agent-skill-picker-discover')).toBeVisible();
			expect(view.queryByText(RECOMMENDED_SKILLS[0].name)).not.toBeInTheDocument();
		});

		it.each([
			{ sync: false, discovery: true, writable: true },
			{ sync: true, discovery: false, writable: true },
			{ sync: true, discovery: true, writable: false },
		])('hides discovery when access is missing (%o)', ({ sync, discovery, writable }) => {
			enableCatalog(discovery);
			if (!writable) mockedStore(useProjectsStore).myProjects[0].scopes = ['projectSkill:read'];
			mockedStore(useSettingsStore).moduleSettings.skills = {
				skillSyncEnabled: sync,
				skillSyncManagedByEnv: false,
			};
			const view = renderModal({ skillRefsEnabled: true, onAttach: vi.fn() });
			expect(view.queryByTestId('agent-skill-picker-discover')).not.toBeInTheDocument();
			expect(view.getByTestId('agent-skill-picker-manage')).toBeVisible();
		});

		it('refreshes skills on return without replacing the picker or overlapping requests', async () => {
			enableCatalog();
			const initial = Promise.withResolvers<SkillListItem[]>();
			const refresh = Promise.withResolvers<SkillListItem[]>();
			listAttachableSkills
				.mockReturnValueOnce(initial.promise)
				.mockReturnValueOnce(refresh.promise);
			const onAttach = vi.fn();
			const view = renderModal({ skillRefsEnabled: true, onAttach });
			const picker = view.getByTestId('agent-skill-picker');

			await fireEvent(window, new Event('focus'));
			await fireEvent(window, new Event('focus'));
			expect(listAttachableSkills).toHaveBeenCalledTimes(1);
			initial.resolve([projectSkill]);
			await view.findByText(projectSkill.name);

			expect(listAttachableSkills).toHaveBeenCalledTimes(2);
			expect(view.getByText(projectSkill.name)).toBeVisible();
			refresh.resolve([projectSkill, instanceSkill]);
			await view.findByText(instanceSkill.name);
			expect(view.getByTestId('agent-skill-picker')).toBe(picker);
			const addedRow = view
				.getAllByTestId('agent-skill-picker-row')
				.find((row) => row.textContent?.includes(instanceSkill.name))!;
			await fireEvent.click(within(addedRow).getByTestId('agent-skill-picker-add'));
			expect(onAttach).toHaveBeenCalledWith(instanceSkill);
		});

		it('keeps the current skills when a refresh fails and retries on the next return', async () => {
			enableCatalog();
			listAttachableSkills.mockResolvedValue([projectSkill]);
			const view = renderModal({ skillRefsEnabled: true, onAttach: vi.fn() });
			await view.findByText(projectSkill.name);
			const error = new Error('Network unavailable');
			listAttachableSkills.mockRejectedValueOnce(error);

			await fireEvent(window, new Event('focus'));

			await waitFor(() =>
				expect(showError).toHaveBeenCalledWith(error, 'agents.builder.skills.picker.loadError'),
			);
			expect(view.getByText(projectSkill.name)).toBeVisible();
			listAttachableSkills.mockResolvedValue([projectSkill, instanceSkill]);
			await fireEvent(window, new Event('focus'));
			expect(await view.findByText(instanceSkill.name)).toBeVisible();
		});

		it('does not refresh when the picker is closed, on another step, or unmounted', async () => {
			enableCatalog();
			listAttachableSkills.mockResolvedValue([projectSkill]);
			const view = renderModal({ skillRefsEnabled: true, onAttach: vi.fn() });
			await view.findByText(projectSkill.name);

			uiStore.modalsById[MODAL_NAME].open = false;
			await fireEvent(window, new Event('focus'));
			uiStore.modalsById[MODAL_NAME].open = true;
			await flushPromises();
			await fireEvent.click(view.getByTestId('agent-skill-picker-create'));
			await fireEvent(window, new Event('focus'));
			view.unmount();
			await fireEvent(window, new Event('focus'));

			expect(listAttachableSkills).toHaveBeenCalledTimes(1);
		});

		it('shows the settings link only on the picker step', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			const { getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
			});

			await fireEvent.click(getByTestId('agent-skill-picker-create'));

			expect(queryByTestId('agent-skill-picker-manage')).not.toBeInTheDocument();
		});

		it('goes from the picker to the upload step and back', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			const { getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
			});

			await fireEvent.click(getByTestId('agent-skill-picker-create'));
			expect(getByTestId('agent-skill-upload')).toBeInTheDocument();

			await fireEvent.click(getByTestId('agent-modal-back'));
			expect(queryByTestId('agent-skill-upload')).not.toBeInTheDocument();
			expect(getByTestId('agent-skill-picker')).toBeVisible();
		});

		it('asks for a default name where "available to" puts the new skill', async () => {
			listAttachableSkills.mockResolvedValue([]);
			const getDefaultName = vi.fn().mockResolvedValue('New skill 3');
			const { getByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
				getDefaultName,
			});

			// "Create" from the project tab makes the skill available to the project.
			await fireEvent.click(getByTestId('agent-skill-picker-create-project'));
			await fireEvent.click(getByTestId('agent-skill-add-manually'));

			expect(getDefaultName).toHaveBeenCalledWith('project');
			await waitFor(() => expect(getTitleInput(document.body)).toHaveValue('New skill 3'));
		});

		it('allows attachment without edit access and keeps the skill read-only', async () => {
			listAttachableSkills.mockResolvedValue([instanceSkill]);
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'sql', name: 'SQL helper', scope: 'instance', canEdit: false }),
			);
			const onAttach = vi.fn();
			const { findByTestId, queryByRole, findByRole } = renderModal({
				skillRefsEnabled: true,
				onAttach,
				onRemove: vi.fn(),
			});

			await userEvent.click(await findByTestId('agent-skill-picker-row-open'));
			await userEvent.click(
				await findByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
			);

			expect(onAttach).toHaveBeenCalledWith(instanceSkill);
			expect(
				queryByRole('button', { name: 'agents.builder.skills.editShared' }),
			).not.toBeInTheDocument();
			expect(await findByTestId('agent-skill-instructions-text')).toHaveTextContent('Instructions');
		});

		it.each([
			{ agentId: 'a2', pinned: false, hiddenAgents: 0, warn: true },
			{ agentId: 'a1', pinned: false, hiddenAgents: 0, warn: false },
			{ agentId: 'a2', pinned: true, hiddenAgents: 0, warn: false },
			{ agentId: 'a1', pinned: false, hiddenAgents: 1, warn: true },
		])(
			'warns before edits that can affect other drafts ($agentId, pinned $pinned, hidden $hiddenAgents)',
			async ({ agentId, pinned, hiddenAgents, warn }) => {
				listAttachableSkills.mockResolvedValue([projectSkill]);
				getSkillDetail.mockResolvedValue({
					...makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
					usedBy: {
						drafts: [{ agentId, agentName: 'Support', projectId: 'p1', version: 1, pinned }],
						pins: [{ agentId: 'a3', agentName: 'Billing', projectId: 'p1', version: 1 }],
						hiddenAgents,
					},
				});
				const { findByTestId, findByRole, queryByText } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
					onRemove: vi.fn(),
				});

				await userEvent.click(await findByTestId('agent-skill-picker-row-open'));
				const edit = await findByRole('button', { name: 'agents.builder.skills.editShared' });
				const warning = 'agents.builder.skills.notice.sharedSave';
				expect(queryByText(warning)).not.toBeInTheDocument();

				await userEvent.click(edit);

				if (warn) expect(queryByText(warning)).toBeVisible();
				else expect(queryByText(warning)).not.toBeInTheDocument();
			},
		);

		it('previews a skill before attachment and lets the user edit it in place', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill, instanceSkill]);
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'sql', name: 'SQL helper', scope: 'instance', canEdit: true }),
			);
			const onAttach = vi.fn().mockResolvedValue(undefined);
			const onConfirm = vi.fn();
			const { findAllByTestId, findByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach,
				onConfirm,
				onRemove: vi.fn(),
			});

			await fireEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[1]);

			expect(await findByTestId('agent-skill-preview')).toBeInTheDocument();
			expect(getSkillDetail).toHaveBeenCalledWith(expect.anything(), 'sql');
			expect(getByTestId('agent-skill-instructions-text')).toHaveTextContent('Instructions');
			expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-attachment-switch')).not.toBeInTheDocument();
			expect(getByTestId('agent-skill-scope-badge')).toBeInTheDocument();
			expect(queryByTestId('agent-skill-menu-change-scope')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-menu-move')).not.toBeInTheDocument();

			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
			);

			await waitFor(() => expect(onAttach).toHaveBeenCalledWith(instanceSkill));
			expect(onConfirm).not.toHaveBeenCalled();
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(getByTestId('agent-skill-attachment-switch')).toHaveAttribute('data-state', 'checked');
			expect(getByTestId('agent-skill-preview')).toBeVisible();

			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.editShared' }),
			);
			expect(getTitleInput(document.body)).toHaveValue('SQL helper');
			expect(getByTestId('agent-skill-create-save')).toBeDisabled();
			await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Write safer SQL.');
			await fireEvent.click(getByTestId('agent-skill-create-save'));

			expect(onConfirm).toHaveBeenCalledWith({
				id: 'sql',
				skill: {
					name: 'SQL helper',
					description: 'SQL helper description',
					instructions: 'Write safer SQL.',
				},
				baseSkillHash: 'hash',
			});
		});

		it('returns to the preview after saving so the user can add the edited skill', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
			);
			const onConfirm = vi
				.fn()
				.mockResolvedValue({ saved: true, skillId: 'tone', skillHash: 'v2' });
			const onAttach = vi.fn();
			const { findByTestId, getByTestId } = renderModal({
				skillRefsEnabled: true,
				onConfirm,
				onAttach,
				onRemove: vi.fn(),
			});

			await userEvent.click(await findByTestId('agent-skill-picker-row-open'));
			await userEvent.click(
				await screen.findByRole('button', { name: 'agents.builder.skills.editShared' }),
			);
			await fireEvent.update(
				getByTestId('agent-skill-instructions-editor'),
				'Write a short reply.',
			);
			await userEvent.click(getByTestId('agent-skill-create-save'));

			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(getByTestId('agent-skill-instructions-text')).toHaveTextContent(
				'Write a short reply.',
			);
			expect(onAttach).not.toHaveBeenCalled();
			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
			);
			expect(onAttach).toHaveBeenCalledWith(projectSkill);
			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.editShared' }),
			);
			expect(getByTestId('agent-skill-create-save')).toBeDisabled();
			await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Reply in two lines.');
			await userEvent.click(getByTestId('agent-skill-create-save'));
			expect(onConfirm).toHaveBeenLastCalledWith(expect.objectContaining({ baseSkillHash: 'v2' }));
		});

		it('allows an attached picker preview to keep its own name', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'tone', name: 'Support tone', scope: 'project', canEdit: true }),
			);
			const onConfirm = vi.fn();
			const { findByTestId, getByTestId } = renderModal({
				skillRefsEnabled: true,
				getAttachedSkills: () => [{ id: 'tone', name: 'Support tone' }],
				onAttach: vi.fn(),
				onRemove: vi.fn(),
				onConfirm,
			});

			await fireEvent.click(await findByTestId('agent-skill-picker-row-open'));
			await findByTestId('agent-skill-preview');
			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.editShared' }),
			);
			await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Be brief and clear.');
			await fireEvent.click(getByTestId('agent-skill-create-save'));

			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'tone',
					skill: expect.objectContaining({
						name: 'Support tone',
						instructions: 'Be brief and clear.',
					}),
				}),
			);
		});

		it('detaches and reattaches a skill without closing its editor', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
			);
			const attached = ref([{ id: 'tone', name: 'Support tone' }]);
			const onAttach = vi.fn().mockImplementation(async () => {
				attached.value = [{ id: 'tone', name: 'Support tone' }];
			});
			const onRemove = vi.fn().mockImplementation(() => {
				attached.value = [];
			});
			const { findByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				getAttachedSkills: () => attached.value,
				onAttach,
				onRemove,
			});

			await fireEvent.click(await findByTestId('agent-skill-picker-row-open'));
			await findByTestId('agent-skill-preview');

			const attachment = getByTestId('agent-skill-attachment-switch');
			expect(attachment).toHaveAttribute('data-state', 'checked');
			expect(queryByTestId('agent-skill-remove')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-footer-hint')).not.toBeInTheDocument();
			await fireEvent.click(attachment);

			await waitFor(() => expect(onRemove).toHaveBeenCalledWith('tone'));
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(
				screen.getByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
			).toBeEnabled();
			expect(getByTestId('agent-skill-preview')).toBeVisible();

			await fireEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
			);
			await waitFor(() => expect(onAttach).toHaveBeenCalledWith(projectSkill));
			expect(getByTestId('agent-skill-attachment-switch')).toHaveAttribute('data-state', 'checked');

			attached.value = [];
			await waitFor(() =>
				expect(queryByTestId('agent-skill-attachment-switch')).not.toBeInTheDocument(),
			);
		});

		it('does not apply a slow attach result to the next previewed skill', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill, instanceSkill]);
			getSkillDetail.mockImplementation(async (_context, id: string) =>
				makeDetail({
					id,
					name: id === 'tone' ? 'Support tone' : 'SQL helper',
					scope: id === 'tone' ? 'project' : 'instance',
					canEdit: true,
				}),
			);
			let finishAttach: () => void = () => {};
			const onAttach = vi.fn(async (skill: AttachableSkill) => {
				if (skill.id === 'tone') {
					await new Promise<void>((resolve) => (finishAttach = resolve));
				}
			});
			const onRemove = vi.fn();
			const { findAllByTestId, findByTestId, getByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach,
				onRemove,
			});

			await userEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[0]);
			await findByTestId('agent-skill-preview');
			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.editShared' }),
			);
			await userEvent.click(getByTestId('agent-skill-attachment-switch'));
			expect(onAttach).toHaveBeenCalledWith(projectSkill);
			await userEvent.click(getByTestId('agent-modal-back'));
			await userEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[1]);
			await findByTestId('agent-skill-preview');
			expect(getByTestId('agent-skill-description-text')).toHaveTextContent(
				'SQL helper description',
			);

			finishAttach();
			await flushPromises();

			expect(
				screen.getByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
			).toBeEnabled();
			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
			);
			await waitFor(() => expect(onAttach).toHaveBeenCalledWith(instanceSkill));
			expect(onRemove).not.toHaveBeenCalled();
		});

		it('returns from the preview to the picker with an empty create form', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			getSkillDetail.mockResolvedValue({
				...makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
				skill: {
					name: 'Support tone',
					description: 'Support tone description',
					instructions: 'Instructions',
					references: [{ path: 'references/old.md', content: 'Old reference' }],
				},
			});
			const { findByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
			});

			await fireEvent.click(await findByTestId('agent-skill-picker-row-open'));
			await findByTestId('agent-skill-preview');
			await fireEvent.click(getByTestId('agent-modal-back'));

			expect(queryByTestId('agent-skill-preview')).not.toBeInTheDocument();
			expect(getByTestId('agent-skill-picker')).toBeVisible();

			await userEvent.click(getByTestId('agent-skill-picker-create'));
			await userEvent.click(getByTestId('agent-skill-add-manually'));

			expect(getTitleInput(document.body)).toHaveValue('New skill');
			expect(getByTestId('agent-skill-description-input').querySelector('input')).toHaveValue('');
			expect(getByTestId('agent-skill-instructions-editor')).toHaveValue('');
			expect(
				queryByTestId('agent-skill-reference-nav-item-references-old-md'),
			).not.toBeInTheDocument();
		});

		describe('workflows outside the agent project', () => {
			const mentioningDetail = () => ({
				...makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
				skill: {
					name: 'Support tone',
					description: 'Use for support',
					instructions: 'Run [Report](n8n://workflow/wf1) and [Archive](n8n://workflow/wf2).',
				},
			});

			function enableWorkflowsInSkills() {
				mockedStore(usePostHog).isVariantEnabled = vi.fn(
					(name: string, variant: string) =>
						name === WORKFLOWS_IN_SKILLS_EXPERIMENT.name &&
						variant === WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
				);
				mockedStore(useWorkflowsListStore).searchWorkflows = vi
					.fn()
					.mockResolvedValue(callableWorkflows(['wf1', 'wf2']));
			}

			it('warns in the preview about each workflow that the agent project cannot use', async () => {
				enableWorkflowsInSkills();
				listAttachableSkills.mockResolvedValue([projectSkill]);
				getSkillDetail.mockResolvedValue(mentioningDetail());
				getAgentSkillWorkflowAccess.mockResolvedValue({ outsideProjectWorkflowIds: ['wf2'] });
				const { findByTestId, findAllByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
					onRemove: vi.fn(),
				});

				await fireEvent.click(await findByTestId('agent-skill-picker-row-open'));

				const warnings = await findAllByTestId('agent-skill-workflow-warnings');
				expect(warnings).toHaveLength(1);
				expect(warnings[0]).toHaveAttribute(
					'aria-label',
					'agents.builder.validation.issue.tool.workflow.notInProject Archive',
				);
				expect(getAgentSkillWorkflowAccess).toHaveBeenCalledWith(
					expect.anything(),
					'p1',
					'a1',
					'tone',
				);
				expect(
					screen.getByRole('button', { name: 'agents.builder.skills.menu.addToThisAgent' }),
				).toBeEnabled();
			});

			it('does not ask for the workflows outside the project while the flag is off', async () => {
				listAttachableSkills.mockResolvedValue([projectSkill]);
				getSkillDetail.mockResolvedValue(mentioningDetail());
				const { findByTestId, queryByTestId } = renderModal({
					skillRefsEnabled: true,
					onAttach: vi.fn(),
				});

				await fireEvent.click(await findByTestId('agent-skill-picker-row-open'));
				await findByTestId('agent-skill-preview');

				expect(getAgentSkillWorkflowAccess).not.toHaveBeenCalled();
				expect(queryByTestId('agent-skill-workflow-warnings')).not.toBeInTheDocument();
			});

			it('warns about each workflow that the agent project cannot use in an attached skill', async () => {
				enableWorkflowsInSkills();
				getSkillDetail.mockResolvedValue(mentioningDetail());
				getAgentSkillWorkflowAccess.mockResolvedValue({ outsideProjectWorkflowIds: ['wf2'] });
				const { findAllByTestId } = renderModal({
					skillRefsEnabled: true,
					skillId: 'tone',
					skill: mentioningDetail().skill,
				});

				const warnings = await findAllByTestId('agent-skill-workflow-warnings');
				expect(warnings).toHaveLength(1);
				expect(warnings[0]).toHaveAttribute(
					'aria-label',
					'agents.builder.validation.issue.tool.workflow.notInProject Archive',
				);
				expect(getAgentSkillWorkflowAccess).toHaveBeenCalledWith(
					expect.anything(),
					'p1',
					'a1',
					'tone',
				);
			});

			it('does not ask for the workflows outside the project for a skill without an agent', async () => {
				enableWorkflowsInSkills();
				getSkillDetail.mockResolvedValue(mentioningDetail());
				const { findAllByTestId, queryByTestId } = renderModal({
					skillId: 'tone',
					skill: mentioningDetail().skill,
					settings: {},
				});

				expect(await findAllByTestId('agent-skill-workflow-item')).toHaveLength(2);
				expect(getAgentSkillWorkflowAccess).not.toHaveBeenCalled();
				expect(queryByTestId('agent-skill-workflow-warnings')).not.toBeInTheDocument();
			});

			it('does not ask for the workflows outside the project of an attached skill while the flag is off', async () => {
				getSkillDetail.mockResolvedValue(mentioningDetail());
				const { findByTestId, queryByTestId } = renderModal({
					skillRefsEnabled: true,
					skillId: 'tone',
					skill: mentioningDetail().skill,
				});

				await findByTestId('agent-skill-file-nav');

				expect(getAgentSkillWorkflowAccess).not.toHaveBeenCalled();
				expect(queryByTestId('agent-skill-workflow-warnings')).not.toBeInTheDocument();
			});
		});

		it('stays on the picker when the preview cannot load', async () => {
			listAttachableSkills.mockResolvedValue([projectSkill]);
			getSkillDetail.mockRejectedValue(new Error('Not found'));
			const { findByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
			});

			await fireEvent.click(await findByTestId('agent-skill-picker-row-open'));

			await waitFor(() =>
				expect(showError).toHaveBeenCalledWith(
					expect.any(Error),
					'agents.builder.skills.picker.previewError',
				),
			);
			expect(queryByTestId('agent-skill-preview')).not.toBeInTheDocument();
			expect(getByTestId('agent-skill-picker')).toBeVisible();
		});

		it.each([
			// The project option names the project, which the modal hides behind it.
			['project', 'Marketing'],
			['instance', 'agents.builder.skills.availableTo.instance'],
		] as const)(
			'saves a new skill for the %s from the availability select',
			async (availableTo, label) => {
				listAttachableSkills.mockResolvedValue([]);
				const onConfirm = vi.fn();
				const { container, getByTestId } = renderModal({
					skillRefsEnabled: true,
					canCreateInstanceSkills: true,
					projectLabel: 'Marketing',
					onAttach: vi.fn(),
					onConfirm,
				});

				await fireEvent.click(getByTestId('agent-skill-picker-create'));
				await fireEvent.click(getByTestId('agent-skill-add-manually'));
				await fireEvent.update(getTitleInput(container), 'Research');
				await fireEvent.update(
					getByTestId('agent-skill-description-input').querySelector('input')!,
					'Use for research',
				);
				await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Read the guide');
				expect(getByTestId(`agent-skill-menu-scope-option-${availableTo}`)).toHaveTextContent(
					label,
				);
				await fireEvent.click(getByTestId(`agent-skill-menu-scope-option-${availableTo}`));
				await fireEvent.click(getByTestId('agent-skill-create-save'));

				expect(onConfirm).toHaveBeenCalledWith(
					expect.objectContaining({ id: undefined, availableTo }),
				);
			},
		);

		it('falls back to "This project" when the project name is unknown', async () => {
			listAttachableSkills.mockResolvedValue([]);
			const { getByTestId, findByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
			});

			await fireEvent.click(getByTestId('agent-skill-picker-create'));
			await fireEvent.click(getByTestId('agent-skill-add-manually'));

			expect(await findByTestId('agent-skill-menu-scope-option-project')).toHaveTextContent(
				'agents.builder.skills.availableTo.project',
			);
		});

		it.each([
			['all', true, 'project'],
			['project', true, 'project'],
			['global', true, 'instance'],
			['global', false, 'project'],
		] as const)(
			'starts a new skill from the %s tab with a matching target (global allowed: %s)',
			async (category, canCreateInstanceSkills, availableTo) => {
				listAttachableSkills.mockResolvedValue([]);
				const onConfirm = vi.fn();
				const { container, getByTestId } = renderModal({
					skillRefsEnabled: true,
					canCreateInstanceSkills,
					onAttach: vi.fn(),
					onConfirm,
				});

				await fireEvent.click(getByTestId(`agent-skill-picker-create-${category}`));
				await fireEvent.click(getByTestId('agent-skill-add-manually'));
				await fireEvent.update(getTitleInput(container), 'Research');
				await fireEvent.update(
					getByTestId('agent-skill-description-input').querySelector('input')!,
					'Use for research',
				);
				await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Read the guide');
				await fireEvent.click(getByTestId('agent-skill-create-save'));

				expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ availableTo }));
			},
		);

		it('checks a new skill name against the skills attached after the picker opened', async () => {
			listAttachableSkills.mockResolvedValue([]);
			const attached = ref<Array<{ id: string; name: string }>>([]);
			const onConfirm = vi.fn();
			const { container, getByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
				getAttachedSkills: () => attached.value,
				onConfirm,
			});

			attached.value = [{ id: 'brand', name: 'P-Brand voice' }];
			await fireEvent.click(getByTestId('agent-skill-picker-create'));
			await fireEvent.click(getByTestId('agent-skill-add-manually'));
			await fireEvent.update(getTitleInput(container), 'p brand voice');
			await fireEvent.update(
				getByTestId('agent-skill-description-input').querySelector('input')!,
				'Use for replies',
			);
			await fireEvent.update(getByTestId('agent-skill-instructions-editor'), 'Be kind');
			await fireEvent.click(getByTestId('agent-skill-create-save'));

			expect(onConfirm).not.toHaveBeenCalled();
			expect(getByTestId('agent-skill-name-error')).toHaveTextContent(
				'agents.builder.skills.validation.nameDuplicate',
			);
		});

		it('offers only this project to a user who may not create global skills', async () => {
			listAttachableSkills.mockResolvedValue([]);
			const { getByTestId, findByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				onAttach: vi.fn(),
			});

			await fireEvent.click(getByTestId('agent-skill-picker-create'));
			await fireEvent.click(getByTestId('agent-skill-add-manually'));

			expect(await findByTestId('agent-skill-menu-scope-option-project')).toBeInTheDocument();
			expect(queryByTestId('agent-skill-menu-scope-option-instance')).not.toBeInTheDocument();
		});

		it('keeps a skill read-only and reports the error when its access check fails', async () => {
			const error = new Error('offline');
			getSkillDetail.mockRejectedValue(error);
			const { findByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				skillId: 'sql',
				skill: { name: 'SQL helper', description: 'Use for SQL', instructions: 'Write SQL' },
				onRemove: vi.fn(),
			});

			await findByTestId('agent-skill-attachment-switch');
			await vi.waitFor(() =>
				expect(showError).toHaveBeenCalledWith(error, 'agents.builder.skills.accessError'),
			);
			expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
			expect(await findByTestId('agent-skill-instructions-text')).toHaveTextContent('Write SQL');
		});

		it('notes the MCP needs of mentioned workflows for a skill that the agent builder opens', async () => {
			mockedStore(usePostHog).isFeatureEnabled = vi.fn(() => true);
			mockedStore(usePostHog).isVariantEnabled = vi.fn(
				(name: string, variant: string) =>
					name === WORKFLOWS_IN_SKILLS_EXPERIMENT.name &&
					variant === WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
			);
			mockedStore(useWorkflowsListStore).searchWorkflows = vi.fn().mockResolvedValue([
				{
					id: 'wf1',
					name: 'Report',
					nodes: [{ type: 'n8n-nodes-base.executeWorkflowTrigger', name: 'Start' }],
					activeVersionId: 'v1',
					settings: { availableInMCP: false },
				},
			]);
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'sql', name: 'SQL helper', scope: 'project', availableToMCP: true }),
			);
			const { findByTestId } = renderModal({
				skillRefsEnabled: true,
				skillId: 'sql',
				skill: {
					name: 'SQL helper',
					description: 'Use for SQL',
					instructions: 'Run [Report](n8n://workflow/wf1).',
				},
			});

			await waitFor(async () =>
				expect(await findByTestId('agent-skill-workflow-notes')).toHaveAttribute(
					'aria-label',
					expect.stringContaining('note.mcpUnavailable'),
				),
			);
		});

		it('warns about the workflow notes that block the agent that opens the skill', async () => {
			mockedStore(usePostHog).isFeatureEnabled = vi.fn(() => false);
			mockedStore(usePostHog).isVariantEnabled = vi.fn(
				(name: string, variant: string) =>
					name === WORKFLOWS_IN_SKILLS_EXPERIMENT.name &&
					variant === WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
			);
			mockedStore(useWorkflowsListStore).searchWorkflows = vi
				.fn()
				.mockResolvedValue([
					{ id: 'wf1', name: 'Report', nodes: [], activeVersionId: null, settings: {} },
				]);
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'sql', name: 'SQL helper', scope: 'project' }),
			);
			const { findByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				skillId: 'sql',
				skill: {
					name: 'SQL helper',
					description: 'Use for SQL',
					instructions: 'Run [Report](n8n://workflow/wf1).',
				},
			});

			expect(await findByTestId('agent-skill-workflow-warnings')).toHaveAttribute(
				'aria-label',
				expect.stringContaining('note.agentTrigger'),
			);
			expect(queryByTestId('agent-skill-workflow-notes')).not.toBeInTheDocument();
		});

		it('shows a skill that the user cannot edit as read-only', async () => {
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'sql', name: 'SQL helper', scope: 'instance', canEdit: false }),
			);
			const onRemove = vi.fn();
			const { findByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				skillId: 'sql',
				skill: { name: 'SQL helper', description: 'Use for SQL', instructions: 'Write SQL' },
				onRemove,
			});

			expect(queryByTestId('agent-skill-footer-hint')).not.toBeInTheDocument();
			expect(await findByTestId('agent-skill-description-text')).toHaveTextContent('Use for SQL');
			expect(getByTestId('agent-skill-read-only-callout')).toHaveTextContent(
				'agents.builder.skills.notice.readOnly.instance',
			);
			expect(queryByTestId('agent-skill-description-input')).not.toBeInTheDocument();
			expect(getSkillDetail).toHaveBeenCalledWith(expect.anything(), 'sql');
			expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-add-reference')).not.toBeInTheDocument();

			await fireEvent.click(getByTestId('agent-skill-attachment-switch'));
			expect(onRemove).toHaveBeenCalledWith('sql');
		});

		describe('where an existing skill can be added', () => {
			const tone = {
				name: 'Support tone',
				description: 'Use for replies',
				instructions: 'Be kind',
			};

			async function renderEdit(
				detail: SkillDetail,
				onConfirm = vi.fn(),
				extra: Pick<AgentSkillModalData, 'canCreateInstanceSkills' | 'onMove'> = {},
			) {
				getSkillDetail.mockResolvedValue(detail);
				const result = renderModal({
					skillRefsEnabled: true,
					skillId: detail.id,
					skill: tone,
					onConfirm,
					onRemove: vi.fn(),
					...extra,
				});
				await result.findByTestId('agent-skill-scope-badge');
				return result;
			}

			it('enables save only after the skill or its target changes', async () => {
				const { getByTestId } = await renderEdit(
					makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
				);

				expect(getByTestId('agent-skill-create-save')).toBeDisabled();

				await fireEvent.update(
					getByTestId('agent-skill-description-input').querySelector('input')!,
					'Use for all replies',
				);

				expect(getByTestId('agent-skill-create-save')).toBeEnabled();
			});

			it('changes the target of a skill that no other agent uses', async () => {
				const onConfirm = vi.fn();
				const onMove = vi.fn().mockResolvedValue({ moved: true });
				const { getByTestId, queryByTestId } = await renderEdit(
					{
						...makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
						usedBy: {
							drafts: [
								{
									agentId: 'a1',
									agentName: 'This agent',
									projectId: 'p1',
									version: 1,
									pinned: false,
								},
							],
							pins: [{ agentId: 'a1', agentName: 'This agent', projectId: 'p1', version: 1 }],
							hiddenAgents: 0,
						},
					},
					onConfirm,
					{ canCreateInstanceSkills: true, onMove },
				);

				// A saved skill moves in the move dialog, as in Settings, without a save.
				expect(queryByTestId('agent-skill-menu-change-scope')).not.toBeInTheDocument();
				await fireEvent.click(getByTestId('agent-skill-menu-move'));
				await fireEvent.click(getByTestId('skill-move-option-instance'));

				await waitFor(() => expect(onMove).toHaveBeenCalledWith('instance'));
				expect(onConfirm).not.toHaveBeenCalled();
			});

			it('does not send a target when the user keeps it', async () => {
				const onConfirm = vi.fn();
				const { getByTestId } = await renderEdit(
					makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
					onConfirm,
				);

				await fireEvent.click(getByTestId('agent-skill-create-save'));

				expect(onConfirm).toHaveBeenCalledWith(
					expect.not.objectContaining({ availableTo: expect.anything() }),
				);
			});

			async function pickTarget(
				result: Awaited<ReturnType<typeof renderEdit>>,
				label: string,
			): Promise<void> {
				await fireEvent.click(result.getByTestId('agent-skill-menu-move'));
				const option = result
					.getAllByTestId(/^skill-move-option-/)
					.find((element) => element.textContent?.trim() === label);
				if (!option) throw new Error(`Expected the ${label} destination`);
				await fireEvent.click(option);
			}

			it('gives the move dialog the target, the users and the asking agent', async () => {
				// The dialog warns and blocks a move that drops another agent. Its own tests cover that.
				const usedBy = {
					drafts: [
						{ agentId: 'a2', agentName: 'Other', projectId: 'p2', version: 1, pinned: false },
					],
					pins: [{ agentId: 'a3', agentName: 'Third', projectId: 'p2', version: null }],
					hiddenAgents: 0,
				};
				const result = await renderEdit({
					...makeDetail({ id: 'tone', name: 'Support tone', scope: 'instance' }),
					usedBy,
				});

				await fireEvent.click(result.getByTestId('agent-skill-menu-move'));

				expect(result.getByTestId('skill-move-option-project')).toHaveAttribute(
					'data-target-project',
					'p1',
				);
				expect(result.getByTestId('skill-move-used-by')).toHaveTextContent('2');
				expect(result.getByTestId('skill-move-keep-agent')).toHaveTextContent('a1');
				expect(result.getByTestId('skill-move-current-scope')).toHaveTextContent(
					'agents.builder.skills.availableTo.instance',
				);
			});

			it('lets the user widen a skill that other agents use to the instance', async () => {
				const onConfirm = vi.fn();
				const onMove = vi.fn().mockResolvedValue({ moved: true });
				const result = await renderEdit(
					{
						...makeDetail({ id: 'tone', name: 'Support tone', scope: 'project' }),
						usedBy: {
							drafts: [
								{ agentId: 'a2', agentName: 'Other', projectId: 'p1', version: 1, pinned: false },
							],
							pins: [],
							hiddenAgents: 1,
						},
					},
					onConfirm,
					{ canCreateInstanceSkills: true, onMove },
				);

				await pickTarget(result, 'agents.builder.skills.availableTo.instance');

				await waitFor(() => expect(onMove).toHaveBeenCalledWith('instance'));
				expect(onConfirm).not.toHaveBeenCalled();
			});

			it('lets the user narrow a skill to the project of every agent that uses it', async () => {
				const onConfirm = vi.fn();
				const onMove = vi.fn().mockResolvedValue({ moved: true });
				const result = await renderEdit(
					{
						...makeDetail({ id: 'tone', name: 'Support tone', scope: 'instance' }),
						usedBy: {
							drafts: [
								{
									agentId: 'a1',
									agentName: 'This agent',
									projectId: 'p1',
									version: 1,
									pinned: false,
								},
							],
							pins: [{ agentId: 'a2', agentName: 'Other', projectId: 'p1', version: 1 }],
							hiddenAgents: 0,
						},
					},
					onConfirm,
					{ onMove },
				);

				await pickTarget(result, 'agents.builder.skills.availableTo.project');

				await waitFor(() => expect(onMove).toHaveBeenCalledWith('project'));
				expect(onConfirm).not.toHaveBeenCalled();
			});
		});

		it('shows a skill on an older version as read-only with a switch to the latest version', async () => {
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'tone', name: 'Support tone', scope: 'project', canEdit: true }),
			);
			const onUseLatestVersion = vi.fn();
			const { findByTestId, getByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				skillId: 'tone',
				skill: { name: 'Support tone', description: 'Use for replies', instructions: 'Be kind' },
				outdated: true,
				onUseLatestVersion,
				onRemove: vi.fn(),
			});

			expect(await findByTestId('agent-skill-footer-hint')).toHaveTextContent(
				'agents.builder.skills.hint.outdated',
			);
			expect(getByTestId('agent-skill-description-text')).toHaveTextContent('Use for replies');
			expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
			expect(getByTestId('agent-skill-attachment-switch')).toBeInTheDocument();

			await fireEvent.click(getByTestId('agent-skill-use-latest'));

			// The editor stays open. The builder sends the saved version to it.
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			expect(onUseLatestVersion).toHaveBeenCalledWith('tone');
		});

		it('shows the skill that the builder sends after a version change, without closing', async () => {
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'tone', name: 'Support tone', scope: 'project', canEdit: true }),
			);
			const data = {
				projectId: 'p1',
				agentId: 'a1',
				skillRefsEnabled: true,
				skillId: 'tone',
				skill: { name: 'Support tone', description: 'Use for replies', instructions: 'Be kind' },
				outdated: true,
				onUseLatestVersion: vi.fn(),
				onConfirm: vi.fn(),
			};
			const { findByTestId, getByTestId, rerender } = renderModal(data);
			expect(await findByTestId('agent-skill-description-text')).toHaveTextContent(
				'Use for replies',
			);

			await rerender({
				modalName: MODAL_NAME,
				data: {
					...data,
					skill: { ...data.skill, description: 'Use for every reply' },
					outdated: false,
				},
			});

			const description = await findByTestId('agent-skill-description-input');
			expect(description.querySelector('input')).toHaveValue('Use for every reply');
			expect(getByTestId('agent-skill-create-save')).toBeDisabled();
			expect(uiStore.closeModal).not.toHaveBeenCalled();
		});

		it('keeps a skill that the user can edit editable', async () => {
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'tone', name: 'Support tone', scope: 'project', canEdit: true }),
			);
			const { findByTestId, queryByTestId } = renderModal({
				skillRefsEnabled: true,
				skillId: 'tone',
				skill: { name: 'Support tone', description: 'Use for replies', instructions: 'Be kind' },
			});

			await waitFor(() => expect(getSkillDetail).toHaveBeenCalled());
			expect(await findByTestId('agent-skill-name-input')).toBeInTheDocument();
			expect(queryByTestId('agent-skill-footer-hint')).not.toBeInTheDocument();
			expect(queryByTestId('agent-skill-description-input')).toBeInTheDocument();
			expect(queryByTestId('agent-skill-create-save')).toBeInTheDocument();
		});
	});
});

describe('AgentSkillModal with workflows in skills', () => {
	const scopeOptions = [
		{ value: 'project:team-1', label: 'Marketing', icon: 'layers' as const },
		{ value: 'project:team-2', label: 'Sales', icon: 'layers' as const },
		{ value: 'instance', label: 'Global', icon: 'globe' as const },
	];

	beforeEach(() => {
		mockedStore(usePostHog).isVariantEnabled = vi.fn(
			(name: string, variant: string) =>
				name === '152_workflows_in_skills' && variant === 'variant',
		);
		mockedStore(useWorkflowsListStore).searchWorkflows = vi.fn().mockResolvedValue([]);
	});

	function renderSettingsSkill(instructions: string, initialScope = 'project:team-1') {
		return renderModal({
			skillId: 's1',
			skill: { ...SAVED_SKILL, instructions },
			settings: { scopeOptions, initialScope },
		});
	}

	it('blocks the other scopes of a project skill with workflows', async () => {
		const { getByTestId } = renderSettingsSkill('Run [Report](n8n://workflow/wf1).');

		await fireEvent.click(getByTestId('agent-skill-menu-move'));

		expect(getByTestId('skill-move-blocked')).toHaveTextContent('project:team-2,instance');
	});

	it('keeps the other scopes of a project skill without workflows', async () => {
		const { getByTestId } = renderSettingsSkill('Keep it short.');

		await fireEvent.click(getByTestId('agent-skill-menu-move'));

		expect(getByTestId('skill-move-blocked')).toHaveTextContent('');
	});

	it('disables the add workflow button of an instance skill', async () => {
		const { findByTestId, queryByTestId } = renderSettingsSkill('Keep it short.', 'instance');

		expect(await findByTestId('skill-workflow-mention-disabled')).toBeDisabled();
		expect(queryByTestId('skill-workflow-mention-button')).not.toBeInTheDocument();
	});
});

describe('AgentSkillModal from Settings', () => {
	it('opens at the form when the caller starts manually, with no Back and a default name', async () => {
		const getDefaultName = vi.fn().mockResolvedValue('New skill 2');
		const { container, queryByTestId } = renderModal({
			settings: {
				initialStep: 'manual',
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				initialScope: 'instance',
				getDefaultName,
			},
		});

		expect(queryByTestId('agent-skill-upload')).not.toBeInTheDocument();
		expect(queryByTestId('agent-modal-back')).not.toBeInTheDocument();
		expect(getDefaultName).toHaveBeenCalledWith('instance');
		await waitFor(() => expect(getTitleInput(container)).toHaveValue('New skill 2'));
	});

	it('saves a skill the caller uploaded with the upload method and no Back', async () => {
		const onConfirm = vi.fn();
		const { getByTestId, queryByTestId } = renderModal({
			onConfirm,
			skill: { name: 'Research', description: 'Use for research', instructions: 'Main' },
			settings: {
				initialMethod: 'upload',
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				initialScope: 'instance',
			},
		});

		expect(queryByTestId('agent-skill-upload')).not.toBeInTheDocument();
		expect(queryByTestId('agent-modal-back')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue('Research');
		// The editor reports the form valid a tick after it renders, as after an in-modal upload.
		await waitFor(() => expect(getByTestId('agent-skill-viewer')).toBeInTheDocument());
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		await waitFor(() =>
			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({ id: undefined, method: 'upload', scope: 'instance' }),
			),
		);
	});

	it('saves a preset skill with its reference files as a new manual skill', async () => {
		const onConfirm = vi.fn();
		const references = [{ path: 'references/frameworks.md', content: 'Use PAS by default.' }];
		const { getByTestId } = renderModal({
			onConfirm,
			skill: {
				name: 'cold-email',
				description: 'Write cold emails',
				instructions: 'Main',
				references,
			},
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				initialScope: 'instance',
			},
		});

		expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue('cold-email');
		expect(
			getByTestId('agent-skill-reference-nav-item-references-frameworks-md'),
		).toHaveTextContent('frameworks.md');
		await waitFor(() => expect(getByTestId('agent-skill-viewer')).toBeInTheDocument());
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		await waitFor(() =>
			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({
					id: undefined,
					method: 'manual',
					scope: 'instance',
					skill: expect.objectContaining({ name: 'cold-email', references }),
				}),
			),
		);
	});

	it('shows a read-only skill without edit controls', () => {
		const { getByTestId, queryByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: { readOnly: true },
		});

		expect(getByTestId('agent-skill-read-only-callout')).toHaveTextContent(
			'settings.context.skills.readOnly',
		);
		expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-add-reference')).not.toBeInTheDocument();
	});

	it('keeps the repository link in the banner and opens GitHub from the menu', async () => {
		mockedStore(useSettingsStore).moduleSettings.skills = {
			skillSyncEnabled: true,
			skillSyncManagedByEnv: false,
		};
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		const { getByTestId, queryByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				readOnly: true,
				syncedFrom: {
					sourceId: 'src-1',
					type: 'github',
					label: 'acme/skills',
					ref: 'main',
					webUrl: 'https://github.com/acme/skills/tree/main/brand-voice',
					canStopSyncing: false,
				},
			},
		});

		const banner = getByTestId('agent-skill-synced-banner');
		expect(banner).toHaveTextContent('settings.context.skills.synced.banner acme/skills · main');
		const sourceLink = within(banner).getByRole('link', { name: 'acme/skills · main' });
		expect(sourceLink).toHaveAttribute(
			'href',
			'https://github.com/acme/skills/tree/main/brand-voice',
		);
		expect(sourceLink).toHaveAttribute('target', '_blank');
		expect(within(banner).queryByTestId('agent-skill-open-in-github')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-open-in-github').closest('footer')).toBeNull();
		expect(queryByTestId('agent-skill-read-only-callout')).not.toBeInTheDocument();
		await userEvent.click(getByTestId('agent-skill-open-in-github'));
		expect(open).toHaveBeenCalledWith(
			'https://github.com/acme/skills/tree/main/brand-voice',
			'_blank',
			'noopener,noreferrer',
		);
		open.mockRestore();
		expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
	});

	it('opens the skill in the Skills hub from the menu of a place outside the hub', async () => {
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		const { getByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: { readOnly: true, showOpenInHub: true },
		});

		await userEvent.click(getByTestId('agent-skill-open-in-hub'));

		expect(resolveRoute).toHaveBeenCalledWith({
			name: VIEWS.SETTINGS_CONTEXT_SKILLS,
			query: { skillId: 's1' },
		});
		expect(open).toHaveBeenCalledWith('/settings/context/skills', '_blank', 'noopener');
		open.mockRestore();
	});

	it('names the remove action with the label of the caller', async () => {
		const onRemove = vi.fn();
		const { getByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: { readOnly: true, onRemove, removeLabel: 'Remove from server' },
		});

		expect(getByTestId('agent-skill-remove')).toHaveTextContent('Remove from server');
		await fireEvent.click(getByTestId('agent-skill-remove'));

		expect(onRemove).toHaveBeenCalledWith('s1');
	});

	it('offers Stop syncing on a synced skill the user may stop syncing', async () => {
		const onStopSyncing = vi.fn();
		const { getByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				readOnly: true,
				syncedFrom: {
					sourceId: 'src-1',
					type: 'github',
					label: 'acme/skills',
					ref: 'main',
					webUrl: 'https://github.com/acme/skills',
					canStopSyncing: true,
				},
				onStopSyncing,
			},
		});

		expect(
			within(getByTestId('agent-skill-synced-banner')).queryByTestId('agent-skill-stop-syncing'),
		).not.toBeInTheDocument();
		const button = getByTestId('agent-skill-stop-syncing');
		expect(button.closest('footer')).toBeNull();
		expect(button).toHaveTextContent('settings.context.skills.stopSyncing.action');
		await userEvent.click(button);

		expect(onStopSyncing).toHaveBeenCalledWith('s1');
	});

	it('disables Stop syncing while a stop runs, so it is sent once', async () => {
		let finish: () => void = () => {};
		const onStopSyncing = vi.fn(
			async () => await new Promise<void>((resolve) => (finish = resolve)),
		);
		const { getByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				readOnly: true,
				syncedFrom: {
					sourceId: 'src-1',
					type: 'github',
					label: 'acme/skills',
					ref: 'main',
					webUrl: 'https://github.com/acme/skills',
					canStopSyncing: true,
				},
				onStopSyncing,
			},
		});

		const button = getByTestId('agent-skill-stop-syncing');
		await userEvent.click(button);
		await userEvent.click(button);

		expect(onStopSyncing).toHaveBeenCalledTimes(1);
		expect(button).toBeDisabled();
		finish();
		await vi.waitFor(() => expect(button).not.toBeDisabled());
	});

	it('hides Stop syncing when the user may not stop syncing the skill', () => {
		const { getByTestId, queryByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				readOnly: true,
				syncedFrom: {
					sourceId: 'src-1',
					type: 'github',
					label: 'acme/skills',
					ref: 'main',
					webUrl: 'https://github.com/acme/skills',
					canStopSyncing: false,
				},
				onStopSyncing: vi.fn(),
			},
		});

		expect(getByTestId('agent-skill-open-in-github')).toBeInTheDocument();
		expect(queryByTestId('agent-skill-stop-syncing')).not.toBeInTheDocument();
	});

	it('reads where a synced skill comes from in the agent builder, and the server keeps it read-only', async () => {
		mockedStore(useSettingsStore).moduleSettings.skills = {
			skillSyncEnabled: true,
			skillSyncManagedByEnv: false,
		};
		getSkillDetail.mockResolvedValue({
			...makeDetail({ id: 's1', name: 'Brand voice', scope: 'project', canEdit: false }),
			syncedFrom: {
				sourceId: 'src-1',
				type: 'github',
				label: 'acme/skills',
				ref: 'main',
				webUrl: 'https://github.com/acme/skills',
				canStopSyncing: true,
			},
		});
		const { findByTestId, queryByTestId } = renderModal({
			skillRefsEnabled: true,
			skillId: 's1',
			skill: SAVED_SKILL,
		});

		expect(await findByTestId('agent-skill-synced-banner')).toHaveTextContent(
			'settings.context.skills.synced.banner acme/skills · main',
		);
		expect(queryByTestId('agent-skill-read-only-callout')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
	});

	// CONTEXT-613: while Skill Sync is off, no update review exists, so the synced banner must not
	// tell the user to "Edit it in GitHub, then review and accept updates here."
	describe('synced skill banner while Skill Sync is off', () => {
		const syncedFrom = {
			sourceId: 'src-1',
			type: 'github' as const,
			label: 'acme/skills',
			ref: 'main',
			webUrl: 'https://github.com/acme/skills/tree/main/brand-voice',
			canStopSyncing: false,
		};

		function setSkillSyncEnabled(enabled: boolean) {
			mockedStore(useSettingsStore).moduleSettings.skills = {
				skillSyncEnabled: enabled,
				skillSyncManagedByEnv: false,
			};
		}

		it('shows the update-review banner while Skill Sync is enabled', () => {
			setSkillSyncEnabled(true);
			const { getByTestId } = renderModal({
				skillId: 's1',
				skill: SAVED_SKILL,
				settings: { readOnly: true, syncedFrom },
			});

			expect(getByTestId('agent-skill-synced-banner')).toHaveTextContent(
				'settings.context.skills.synced.banner acme/skills · main',
			);
		});

		it('keeps the source link without prompting for update review when the Skill Sync switch is off', () => {
			setSkillSyncEnabled(false);
			const { getByTestId } = renderModal({
				skillId: 's1',
				skill: SAVED_SKILL,
				settings: { readOnly: true, syncedFrom },
			});

			const banner = getByTestId('agent-skill-synced-banner');
			expect(banner).toHaveTextContent(
				'settings.context.skills.synced.bannerSyncOff acme/skills · main',
			);
			expect(banner.textContent ?? '').not.toMatch(
				/(?:^|\s)settings\.context\.skills\.synced\.banner(?:\s|$)/,
			);
			expect(within(banner).getByRole('link', { name: 'acme/skills · main' })).toHaveAttribute(
				'href',
				'https://github.com/acme/skills/tree/main/brand-voice',
			);
		});

		it('guides an editor to stop syncing and keeps the Stop syncing action when the Skill Sync switch is off', async () => {
			setSkillSyncEnabled(false);
			const onStopSyncing = vi.fn();
			const { getByTestId } = renderModal({
				skillId: 's1',
				skill: SAVED_SKILL,
				settings: {
					readOnly: true,
					syncedFrom: { ...syncedFrom, canStopSyncing: true },
					onStopSyncing,
				},
			});

			const banner = getByTestId('agent-skill-synced-banner');
			expect(banner).toHaveTextContent(
				'settings.context.skills.synced.bannerSyncOffCanStop acme/skills · main',
			);
			expect(within(banner).getByRole('link', { name: 'acme/skills · main' })).toHaveAttribute(
				'href',
				'https://github.com/acme/skills/tree/main/brand-voice',
			);
			await userEvent.click(getByTestId('agent-skill-stop-syncing'));
			expect(onStopSyncing).toHaveBeenCalledWith('s1');
		});
	});

	it('returns the chosen scope with a new skill', async () => {
		const onConfirm = vi.fn();
		const { getByTestId } = renderModal({
			onConfirm,
			settings: {
				scopeOptions: [
					{ value: 'project:personal-1', label: 'Personal project', icon: 'user' },
					{ value: 'project:team-1', label: 'Marketing', icon: 'layers' },
				],
				initialScope: 'project:team-1',
			},
		});
		await fireEvent.change(getByTestId('agent-skill-skill-md-file-input'), {
			target: {
				files: [new File(['---\nname: Research\ndescription: Use it\n---\nBody'], 'SKILL.md')],
			},
		});
		await waitFor(() => expect(getByTestId('agent-skill-viewer')).toBeInTheDocument());

		// Pick the option that is not the initial one, so the test fails if the choice is lost.
		await chooseScopeOption('Personal project');
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith({
			id: undefined,
			skill: { name: 'Research', description: 'Use it', instructions: 'Body' },
			scope: 'project:personal-1',
			method: 'upload',
		});
		// Settings has no agent, so the builder's import event is not sent.
		expect(trackImportedSkill).not.toHaveBeenCalled();
	});

	it('shows the scope of a saved skill without letting the user change it', () => {
		const { getByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				initialScope: 'instance',
				scopeLockedReason: 'You cannot change it.',
			},
		});

		const badge = getByTestId('agent-skill-scope-badge');
		expect(badge).toHaveTextContent('Global');
		// A locked scope is a plain badge, not a button that opens the scope menu.
		expect(badge.tagName).toBe('SPAN');
	});

	it('shows the project icon in a display-only scope badge', async () => {
		mockedStore(useProjectsStore).myProjects = [
			{ id: 'p1', name: 'Marketing', type: 'team', icon: { type: 'emoji', value: '🚀' } },
		] as ProjectListItem[];
		const { getByTestId, queryByRole } = renderModal({
			realMenu: true,
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				scopeOptions: [{ value: 'project:p1', label: 'Marketing', icon: 'layers' }],
				initialScope: 'project:p1',
			},
		});

		const badge = getByTestId('agent-skill-scope-badge');
		expect(badge).toHaveTextContent(/🚀\s*Marketing/);
		expect(badge.tagName).toBe('SPAN');
		await userEvent.click(badge);
		expect(queryByRole('menu')).not.toBeInTheDocument();
		expect(badge.querySelector('button')).toBeNull();
	});

	it('shows the personal icon for an unlisted project from Settings', () => {
		const { getByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				scopeOptions: [{ value: 'project:other-personal', label: 'Ada', icon: 'user' }],
				initialScope: 'project:other-personal',
				projectType: 'personal',
			},
		});

		expect(
			getByTestId('agent-skill-scope-badge').querySelector('[data-icon="user"]'),
		).not.toBeNull();
		expect(getSkillDetail).not.toHaveBeenCalled();
	});

	it('shows the server project icon, and the chosen option icon after a scope change', async () => {
		const { getByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				scopeOptions: [
					{
						value: 'project:other-personal',
						label: 'Ada',
						icon: 'user',
						projectIcon: { type: 'emoji', value: '🦊' },
					},
					{
						value: 'project:team-1',
						label: 'Marketing',
						icon: 'layers',
						projectIcon: { type: 'emoji', value: '🚀' },
					},
				],
				initialScope: 'project:other-personal',
				projectType: 'personal',
				projectIcon: { type: 'emoji', value: '🦊' },
			},
		});

		expect(getByTestId('agent-skill-scope-badge')).toHaveTextContent(/🦊\s*Ada/);

		await moveScopeTo('Marketing');

		const badge = getByTestId('agent-skill-scope-badge');
		expect(badge).toHaveTextContent(/🚀\s*Marketing/);
		// The saved personal type belongs to the saved scope only.
		expect(badge.querySelector('[data-icon="user"]')).toBeNull();
	});

	it('sends each destination to the move dialog, without the current scope', async () => {
		const { getByTestId, queryByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				scopeOptions: [
					{ value: 'instance', label: 'Global', icon: 'globe' },
					{
						value: 'project:team-1',
						label: 'Marketing',
						icon: 'layers',
						projectIcon: { type: 'emoji', value: '🚀' },
					},
					{
						value: 'project:team-2',
						label: 'Sales',
						icon: 'layers',
						projectIcon: { type: 'icon', value: 'briefcase' },
					},
					{ value: 'project:team-3', label: 'Ops', icon: 'layers' },
				],
				initialScope: 'instance',
			},
		});

		await fireEvent.click(getByTestId('agent-skill-menu-move'));

		// The current scope is no destination; each other scope is one.
		expect(queryByTestId('skill-move-option-instance')).not.toBeInTheDocument();
		expect(getByTestId('skill-move-option-project:team-1')).toHaveTextContent('Marketing');
		expect(getByTestId('skill-move-option-project:team-2')).toHaveTextContent('Sales');
		expect(getByTestId('skill-move-option-project:team-3')).toHaveTextContent('Ops');
		expect(getByTestId('skill-move-current-scope')).toHaveTextContent('Global');
	});

	it("shows the agent's project icon in the builder's Change scope menu", async () => {
		mockedStore(useProjectsStore).myProjects = [
			{ id: 'p1', name: 'Marketing', type: 'team', icon: { type: 'emoji', value: '🚀' } },
		] as ProjectListItem[];
		listAttachableSkills.mockResolvedValue([]);
		const { getByTestId, findByTestId } = renderModal({
			skillRefsEnabled: true,
			canCreateInstanceSkills: true,
			projectLabel: 'Marketing',
			onAttach: vi.fn(),
		});

		await fireEvent.click(getByTestId('agent-skill-picker-create'));
		await fireEvent.click(getByTestId('agent-skill-add-manually'));

		expect(
			(await findByTestId('agent-skill-menu-scope-option-project')).getAttribute('data-item-icon'),
		).toBe('🚀');
		expect(
			getByTestId('agent-skill-menu-scope-option-instance').getAttribute('data-item-icon'),
		).toBe('globe');
	});

	it('keeps a synced skill scope locked without a badge dropdown', async () => {
		const onConfirm = vi.fn();
		const { getByTestId, queryByTestId, queryByRole } = renderModal({
			realMenu: true,
			skillId: 's1',
			skill: SAVED_SKILL,
			onConfirm,
			settings: {
				scopeOptions: [
					{ value: 'instance', label: 'Global', icon: 'globe' },
					{ value: 'project:p1', label: 'Marketing', icon: 'layers' },
				],
				initialScope: 'instance',
				syncedFrom: {
					sourceId: 'src-1',
					type: 'github',
					label: 'acme/skills',
					ref: 'release/next',
					webUrl: 'https://github.com/acme/skills/tree/release/next',
					canStopSyncing: false,
				},
			},
		});

		expect(getByTestId('agent-skill-source-link')).toHaveTextContent('acme/skills · release/next');
		const badge = getByTestId('agent-skill-scope-badge');
		expect(badge.closest('button, [role="button"], [aria-haspopup]')).toBeNull();
		await userEvent.click(badge);
		expect(queryByRole('menu')).not.toBeInTheDocument();
		await userEvent.click(getByTestId('agent-skill-header-menu'));
		expect(queryByTestId('agent-skill-menu-move')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-stop-syncing')).not.toBeInTheDocument();
		expect(
			queryByRole('menuitem', { name: 'settings.context.skills.synced.openInGithub' }),
		).toBeInTheDocument();
		expect(getByTestId('agent-skill-scope-badge')).toHaveTextContent('Global');
		expect(onConfirm).not.toHaveBeenCalled();
	});

	describe('for a custom MCP server', () => {
		const serverSkill = makeListItem({ id: 'tone', name: 'Support tone', scope: 'project' });
		const sharedSkill = makeListItem({ id: 'sql', name: 'SQL helper', scope: 'instance' });

		function renderServerPicker(options: Parameters<typeof renderModal>[0] = {}) {
			const listSkills = vi.fn().mockResolvedValue([serverSkill, sharedSkill]);
			const onAttach = vi.fn().mockResolvedValue(undefined);
			const view = renderModal({
				settings: { pickerTarget: 'mcp_server', listSkills },
				skillRefsEnabled: true,
				onAttach,
				getAttachedSkills: () => [{ id: sharedSkill.id, name: sharedSkill.name }],
				onRemove: vi.fn(),
				...options,
			});
			return { ...view, listSkills, onAttach };
		}

		it('lists the skills of the server, names the server and adds a skill', async () => {
			const { findAllByTestId, getAllByTestId, listSkills, onAttach } = renderServerPicker();

			expect(await findAllByTestId('agent-skill-picker-row')).toHaveLength(2);
			expect(listSkills).toHaveBeenCalledTimes(1);
			expect(listAttachableSkills).not.toHaveBeenCalled();
			// A skill that the server has shows as added.
			const [toAdd] = getAllByTestId('agent-skill-picker-add');
			expect(getAllByTestId('agent-skill-picker-added')).toHaveLength(1);
			expect(toAdd).toHaveAttribute(
				'aria-label',
				'agents.builder.skills.picker.addAriaLabel.mcpServer Support tone',
			);

			await fireEvent.click(toAdd);

			expect(onAttach).toHaveBeenCalledWith(serverSkill);
		});

		it('lets the user edit a skill before adding it to a server', async () => {
			getSkillDetail.mockResolvedValue(
				makeDetail({ id: 'tone', name: 'Support tone', scope: 'project', canEdit: true }),
			);
			const { findAllByTestId, findByTestId, getByTestId, queryByTestId } = renderServerPicker();

			await fireEvent.click((await findAllByTestId('agent-skill-picker-row-open'))[0]);

			expect(await findByTestId('agent-skill-preview')).toBeInTheDocument();
			expect(
				screen.getByRole('button', { name: 'agents.builder.skills.attachment.mcpServer' }),
			).toBeEnabled();
			await userEvent.click(
				screen.getByRole('button', { name: 'agents.builder.skills.editShared' }),
			);
			expect(getByTestId('agent-skill-instructions-editor')).toBeInTheDocument();
			expect(getByTestId('agent-skill-create-save')).toBeInTheDocument();
			expect(getByTestId('agent-skill-attachment-switch')).toHaveAccessibleName(
				'agents.builder.skills.attachment.mcpServer',
			);
			expect(queryByTestId('agent-skill-footer-hint')).not.toBeInTheDocument();
		});

		it('tags the "Manage skills" link with the server source', async () => {
			const open = vi.spyOn(window, 'open').mockReturnValue(null);
			const { getByTestId } = renderServerPicker();

			await fireEvent.click(getByTestId('agent-skill-picker-manage'));

			expect(resolveRoute).toHaveBeenCalledWith({
				name: VIEWS.SETTINGS_CONTEXT_SKILLS,
				query: { skillsFrom: 'mcp_server_picker_manage' },
			});
			expect(open).toHaveBeenCalledWith('/settings/context/skills', '_blank', 'noopener');
			open.mockRestore();
		});

		it('tags a recommended skill with the server entry point', async () => {
			recommendedSkills.show.value = true;
			const onConfirm = vi.fn().mockResolvedValue({ saved: true, skillId: 'skill-new' });
			const { findByLabelText, getByTestId } = renderServerPicker({ onConfirm });

			expect(recommendedSkills.trackCardsShown).toHaveBeenCalledExactlyOnceWith(
				'mcp_server_skill_modal',
			);
			await fireEvent.click(
				await findByLabelText('experiments.recommendedSkills.useAriaLabel cold-email'),
			);
			await waitFor(() =>
				expect(getByTestId('agent-skill-name-input').querySelector('input')!).toHaveValue(
					'cold-email',
				),
			);
			await fireEvent.click(getByTestId('agent-skill-create-save'));

			await waitFor(() =>
				expect(recommendedSkills.trackSkillAdded).toHaveBeenCalledWith(
					'cold-email',
					'skill-new',
					'mcp_server_skill_modal',
				),
			);
			recommendedSkills.show.value = false;
		});
	});

	describe('moving a saved skill from Settings', () => {
		const settings = {
			scopeOptions: [
				{
					value: 'project:p1',
					label: 'Marketing',
					icon: 'layers' as const,
					target: { projectId: 'p1' },
				},
				{
					value: 'project:p2',
					label: 'Personal project',
					icon: 'user' as const,
					target: { projectId: 'p2' },
				},
				{
					value: 'instance',
					label: 'Global',
					icon: 'globe' as const,
					target: { projectId: null },
				},
			],
			initialScope: 'project:p1',
			usedBy: {
				drafts: [
					{
						agentId: 'a1',
						agentName: 'FirstClassDarwin',
						projectId: 'p1',
						version: 1,
						pinned: false,
					},
				],
				pins: [],
				hiddenAgents: 0,
			},
		};

		it('hands the agents that use the skill to the move dialog', async () => {
			const onConfirm = vi.fn();
			const { getByTestId } = renderModal({
				skillId: 's1',
				skill: SAVED_SKILL,
				onConfirm,
				settings,
			});

			await fireEvent.click(getByTestId('agent-skill-menu-move'));

			// The dialog warns and blocks a move that drops the agent; the modal hands it over.
			expect(getByTestId('skill-move-used-by')).toHaveTextContent('1');
			expect(onConfirm).not.toHaveBeenCalled();
		});

		it('moves a skill in use to the instance without a save', async () => {
			const onConfirm = vi.fn();
			const onMove = vi.fn().mockResolvedValue({ moved: true });
			renderModal({
				skillId: 's1',
				skill: SAVED_SKILL,
				onConfirm,
				onMove,
				settings,
			});

			await moveScopeTo('Global');

			expect(onMove).toHaveBeenCalledWith('instance');
			expect(onConfirm).not.toHaveBeenCalled();
		});
	});

	it.each(['project:p1', 'project:personal', 'instance'])(
		'omits the current scope %s from the move destinations and closes on a move',
		async (initialScope) => {
			const scopeOptions = [
				{ value: 'project:p1', label: 'Marketing', icon: 'layers' as const },
				{ value: 'project:personal', label: 'Personal project', icon: 'user' as const },
				{ value: 'instance', label: 'Global', icon: 'globe' as const },
			];
			const { getByTestId, queryByTestId } = renderModal({
				skillId: 's1',
				skill: SAVED_SKILL,
				settings: { scopeOptions, initialScope },
			});
			await fireEvent.click(getByTestId('agent-skill-menu-move'));
			expect(queryByTestId(`skill-move-option-${initialScope}`)).not.toBeInTheDocument();
			expect(getByTestId('skill-move-current-scope')).toHaveTextContent(
				scopeOptions.find(({ value }) => value === initialScope)!.label,
			);
			const destination = scopeOptions.find(({ value }) => value !== initialScope)!;
			await fireEvent.click(getByTestId(`skill-move-option-${destination.value}`));
			// The move applied at once, so the dialog closed.
			expect(queryByTestId('skill-move-dialog')).not.toBeInTheDocument();
			expect(getByTestId('agent-skill-scope-badge')).toHaveTextContent(destination.label);
		},
	);

	it('asks the server for a free default name when a skill is started by hand', async () => {
		const getDefaultName = vi.fn().mockResolvedValue('New skill 3');
		const { getByTestId } = renderModal({
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				initialScope: 'instance',
				getDefaultName,
			},
		});

		await fireEvent.click(getByTestId('agent-skill-add-manually'));

		expect(getDefaultName).toHaveBeenCalledWith('instance');
		await waitFor(() => expect(getTitleInput(document.body)).toHaveValue('New skill 3'));
	});

	it('blocks Save until the default name lookup answers', async () => {
		let answer: (name: string) => void = () => {};
		const { getByTestId } = renderModal({
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				getDefaultName: vi.fn(
					async () => await new Promise<string>((resolve) => (answer = resolve)),
				),
			},
		});

		await fireEvent.click(getByTestId('agent-skill-add-manually'));

		expect(getByTestId('agent-skill-create-save')).toBeDisabled();
		answer('New skill 2');
		await waitFor(() => expect(getByTestId('agent-skill-create-save')).not.toBeDisabled());
	});

	it('ignores an answer that a newer lookup replaced', async () => {
		const answers: Array<(name: string) => void> = [];
		const { getByTestId } = renderModal({
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				getDefaultName: vi.fn(
					async () => await new Promise<string>((resolve) => answers.push(resolve)),
				),
			},
		});

		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		await fireEvent.click(getByTestId('agent-modal-back'));
		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		answers[1]('New skill 3');
		await waitFor(() => expect(getTitleInput(document.body)).toHaveValue('New skill 3'));
		answers[0]('New skill 2');
		await new Promise(process.nextTick);

		expect(getTitleInput(document.body)).toHaveValue('New skill 3');
	});

	it('keeps the local default name when the server does not answer', async () => {
		const { getByTestId } = renderModal({
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				getDefaultName: vi.fn().mockRejectedValue(new Error('offline')),
			},
		});

		await fireEvent.click(getByTestId('agent-skill-add-manually'));
		await new Promise(process.nextTick);

		expect(getTitleInput(document.body)).toHaveValue('New skill');
	});

	it('does not ask for a default name when an existing skill is edited', () => {
		const getDefaultName = vi.fn();
		renderModal({ skillId: 's1', skill: SAVED_SKILL, settings: { getDefaultName } });

		expect(getDefaultName).not.toHaveBeenCalled();
	});

	it('keeps the scope field out of the agent builder', () => {
		const { queryByTestId } = renderModal({ skillId: 's1', skill: SAVED_SKILL });

		expect(queryByTestId('agent-skill-scope')).not.toBeInTheDocument();
	});

	it('hides the MCP toggle when Settings gives no MCP availability', () => {
		const { queryByTestId } = renderModal({
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				initialScope: 'instance',
			},
		});

		expect(queryByTestId('skill-available-to-mcp')).not.toBeInTheDocument();
	});

	it('saves a change of the MCP toggle as a change of the skill', async () => {
		const onConfirm = vi.fn();
		const { getByTestId, getByText } = renderModal({
			onConfirm,
			skillId: 's1',
			skill: SAVED_SKILL,
			settings: {
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' }],
				initialScope: 'instance',
				availableToMCP: false,
			},
		});

		expect(getByText('settings.context.skills.modal.mcp.toggle')).toBeInTheDocument();
		expect(getByTestId('agent-skill-create-save')).toBeDisabled();
		await userEvent.click(getByTestId('agent-skill-menu-mcp'));
		await fireEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({ id: 's1', skill: SAVED_SKILL, availableToMCP: true }),
		);
	});
});

function makeListItem(
	overrides: Pick<SkillListItem, 'id' | 'name' | 'scope'> & Partial<SkillListItem>,
): SkillListItem {
	return {
		description: `${overrides.name} description`,
		projectId: overrides.scope === 'project' ? 'p1' : null,
		projectName: overrides.scope === 'project' ? 'Marketing' : null,
		projectType: overrides.scope === 'project' ? 'team' : null,
		source: 'ui',
		createdBy: null,
		latestVersion: 1,
		availableToAssistant: false,
		usedByAgents: 0,
		availableToMCP: false,
		canEdit: true,
		canDelete: true,
		canStopSyncing: false,
		syncState: null,
		sourceId: null,
		createdAt: '2026-10-01T00:00:00.000Z',
		updatedAt: '2026-10-01T00:00:00.000Z',
		...overrides,
	};
}

function makeDetail(
	overrides: Pick<SkillListItem, 'id' | 'name' | 'scope'> & Partial<SkillListItem>,
): SkillDetail {
	const item = makeListItem(overrides);
	return {
		...item,
		skill: { name: item.name, description: item.description, instructions: 'Instructions' },
		skillHash: 'hash',
		usedBy: { drafts: [], pins: [], hiddenAgents: 0 },
		syncedFrom: null,
	};
}

/** Moves a saved skill from Settings through the move dialog, by destination label. */
async function moveScopeTo(label: string) {
	await fireEvent.click(screen.getByTestId('agent-skill-menu-move'));
	const option = screen
		.getAllByTestId(/^skill-move-option-/)
		.find((element) => element.textContent?.trim() === label);
	if (!option) throw new Error(`Expected the ${label} destination`);
	await fireEvent.click(option);
}

/** Picks a scope from the header menu by its label. */
async function chooseScopeOption(label: string) {
	const option = screen
		.getAllByTestId(/^agent-skill-menu-scope-option-/)
		.find((element) => element.textContent?.trim() === label);
	if (!option) throw new Error(`Expected the ${label} option`);
	await userEvent.click(option);
}

function getTitleInput(container: Element): HTMLInputElement {
	const input = container.querySelector<HTMLInputElement>(
		'[data-testid="agent-skill-name-input"] input',
	);
	if (!input) throw new Error('Expected an editable skill name');
	return input;
}

function makeReferences(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		path: index === 0 ? 'references/reference.md' : `references/reference-${index + 1}.md`,
		content: 'Reference',
	}));
}

describe('Assistant availability', () => {
	const savedSkill = { name: 'Tone', description: 'Writing style', instructions: 'Be brief.' };
	const settings = {
		scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' as const }],
		initialScope: 'instance',
	};

	const selectScope = moveScopeTo;

	it.each([
		['availableToAssistant', 'agent-skill-menu-assistant', 'instance', 'Marketing', 'project:p1'],
		['availableToAssistant', 'agent-skill-menu-assistant', 'project:p1', 'Global', 'instance'],
		['availableToMCP', 'agent-skill-menu-mcp', 'instance', 'Marketing', 'project:p1'],
		['availableToMCP', 'agent-skill-menu-mcp', 'project:p1', 'Global', 'instance'],
	] as const)(
		'keeps an unsaved %s toggle out of a move from %s and saves it later',
		async (field, toggleTestId, initialScope, label, scope) => {
			const onConfirm = vi.fn();
			const onMove = vi.fn().mockResolvedValue({ moved: true });
			const { getByTestId } = renderModal({
				skill: savedSkill,
				skillId: 'skill-1',
				onConfirm,
				onMove,
				settings: {
					scopeOptions: [
						{ value: 'instance', label: 'Global', icon: 'globe' as const },
						{ value: 'project:p1', label: 'Marketing', icon: 'layers' as const },
					],
					initialScope,
					[field]: false,
				},
			});
			await userEvent.click(getByTestId(toggleTestId));
			await selectScope(label);

			await waitFor(() => expect(onMove).toHaveBeenCalledWith(scope));
			expect(onConfirm).not.toHaveBeenCalled();
			expect(mockedStore(useUIStore).closeModal).not.toHaveBeenCalled();

			await userEvent.click(getByTestId('agent-skill-create-save'));
			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({ scope, [field]: true, skill: savedSkill }),
			);
		},
	);

	it('saves a toggle-only change with the existing form', async () => {
		const onConfirm = vi.fn();
		const { getByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'skill-1',
			onConfirm,
			settings: { ...settings, availableToAssistant: false },
		});
		const save = getByTestId('agent-skill-create-save');
		expect(save).toBeDisabled();
		await userEvent.click(getByTestId('agent-skill-menu-assistant'));
		expect(save).not.toBeDisabled();
		await userEvent.click(save);
		await waitFor(() =>
			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({ availableToAssistant: true, skill: savedSkill }),
			),
		);
	});

	it('hides the toggle for a read-only skill', () => {
		const { queryByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'skill-1',
			settings: { ...settings, availableToAssistant: true, readOnly: true },
		});
		expect(queryByTestId('skill-assistant-availability')).not.toBeInTheDocument();
	});

	it('does not show the toggle when the caller does not enable it', () => {
		const { queryByTestId } = renderModal({ skill: savedSkill, skillId: 'skill-1', settings });
		expect(queryByTestId('skill-assistant-availability')).not.toBeInTheDocument();
	});
});

// Settings opens a synced skill as it does any skill with `canEdit: false`: `readOnly` is set.
// `syncedFrom.canStopSyncing` tells if the user has the edit permission on the skill.
describe('availability of a synced skill', () => {
	const syncedSkill: AgentSkill = {
		name: 'Tone',
		description: 'Writing style',
		instructions: 'Be brief.',
		references: [{ path: 'references/guide.md', content: 'Read this.' }],
	};

	function renderSynced(canStopSyncing: boolean, onConfirm = vi.fn()) {
		return renderModal({
			skill: syncedSkill,
			skillId: 'skill-1',
			onConfirm,
			settings: {
				readOnly: true,
				scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' as const }],
				initialScope: 'instance',
				availableToAssistant: false,
				availableToMCP: false,
				syncedFrom: {
					sourceId: 'src-1',
					type: 'github',
					label: 'acme/skills',
					ref: 'main',
					webUrl: 'https://github.com/acme/skills',
					canStopSyncing,
				},
				...(canStopSyncing ? { onStopSyncing: vi.fn() } : {}),
			},
		});
	}

	it('shows the Assistant and MCP toggles to a user who can edit the skill', () => {
		const { getByTestId } = renderSynced(true);

		expect(getByTestId('agent-skill-menu-assistant')).not.toBeDisabled();
		expect(getByTestId('agent-skill-menu-mcp')).not.toBeDisabled();
	});

	it('saves the availability of a synced skill and keeps its content read-only', async () => {
		const onConfirm = vi.fn();
		const { getByTestId, queryByTestId } = renderSynced(true, onConfirm);

		expect(queryByTestId('agent-skill-name-input')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-add-reference')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-menu-change-scope')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-description-text')).toHaveTextContent('Writing style');
		expect(getByTestId('agent-skill-instructions-text')).toBeInTheDocument();
		expect(queryByTestId('agent-skill-description-input')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-instructions-editor')).not.toBeInTheDocument();

		await userEvent.click(getByTestId('agent-skill-reference-nav-item-references-guide-md'));
		expect(getByTestId('agent-skill-reference-text')).toHaveTextContent('Read this.');
		expect(queryByTestId('agent-skill-reference-name-input')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-reference-editor')).not.toBeInTheDocument();
		expect(
			queryByTestId('agent-skill-reference-nav-item-references-guide-md-remove'),
		).not.toBeInTheDocument();

		await userEvent.click(getByTestId('agent-skill-menu-assistant'));
		await userEvent.click(getByTestId('agent-skill-menu-mcp'));
		await userEvent.click(getByTestId('agent-skill-create-save'));

		await waitFor(() =>
			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({
					id: 'skill-1',
					skill: syncedSkill,
					availableToAssistant: true,
					availableToMCP: true,
				}),
			),
		);
		expect(onConfirm.mock.calls[0][0]).not.toHaveProperty('scope');
	});

	it('does not let a user without the edit permission change the toggles', async () => {
		const onConfirm = vi.fn();
		const { queryByTestId } = renderSynced(false, onConfirm);

		for (const testId of ['agent-skill-menu-assistant', 'agent-skill-menu-mcp']) {
			const item = queryByTestId(testId);
			expect(item === null || item.hasAttribute('disabled')).toBe(true);
		}
		expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
		expect(onConfirm).not.toHaveBeenCalled();
	});
});

describe('header and footer', () => {
	const savedSkill = { name: 'Tone', description: 'Writing style', instructions: 'Be brief.' };
	const settings = {
		scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' as const }],
		initialScope: 'instance',
	};

	beforeEach(() => {
		getSkillDetail.mockResolvedValue(makeDetail({ id: 'tone', name: 'Tone', scope: 'project' }));
	});

	it('names the footer button Close on the form', () => {
		const { getByTestId } = renderModal({ skill: savedSkill, skillId: 'tone', settings });

		expect(getByTestId('agent-modal-cancel')).toHaveTextContent('generic.close');
	});

	it('keeps the same size on the form, so opening a version does not resize it', () => {
		const { getByTestId } = renderModal({ skill: savedSkill, skillId: 'tone', settings });

		expect(getByTestId('agent-skill-modal')).toHaveAttribute('data-fixed-size', 'true');
	});

	it('edits Assistant and MCP availability from the menu', async () => {
		const onConfirm = vi.fn();
		const { container, getByTestId, getByRole, queryByRole } = renderModal({
			realMenu: true,
			skill: savedSkill,
			skillId: 'tone',
			onConfirm,
			settings: { ...settings, availableToAssistant: false, availableToMCP: true },
		});

		expect(container.querySelector('header [role="switch"]')).toBeNull();
		expect(queryByRole('menu')).not.toBeInTheDocument();
		const openMenu = async () => await userEvent.click(getByTestId('agent-skill-header-menu'));
		await openMenu();
		const assistantItem = () =>
			getByRole('menuitemcheckbox', { name: 'settings.context.skills.assistant.toggle' });
		const mcpItem = () =>
			getByRole('menuitemcheckbox', { name: 'settings.context.skills.modal.mcp.toggle' });
		expect(assistantItem()).not.toBeChecked();
		expect(mcpItem()).toBeChecked();
		assistantItem().focus();
		await userEvent.keyboard('{Enter}');
		expect(queryByRole('menu')).toBeInTheDocument();
		expect(assistantItem()).toBeChecked();
		await userEvent.click(mcpItem());
		expect(queryByRole('menu')).toBeInTheDocument();
		expect(mcpItem()).not.toBeChecked();
		await userEvent.keyboard('{Escape}');
		await userEvent.click(getByTestId('agent-skill-create-save'));

		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				availableToAssistant: true,
				availableToMCP: false,
			}),
		);
	});

	it('disables availability menu items while saving', async () => {
		let finish: (value?: undefined) => void = () => {};
		const onConfirm = vi.fn(
			async () => await new Promise<undefined>((resolve) => (finish = resolve)),
		);
		const { getByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'tone',
			onConfirm,
			settings: { ...settings, availableToAssistant: false, availableToMCP: false },
		});
		await userEvent.click(getByTestId('agent-skill-menu-assistant'));
		await userEvent.click(getByTestId('agent-skill-create-save'));

		expect(getByTestId('agent-skill-menu-assistant')).toBeDisabled();
		expect(getByTestId('agent-skill-menu-mcp')).toBeDisabled();
		finish();
		await waitFor(() => expect(getByTestId('agent-skill-menu-mcp')).not.toBeDisabled());
	});

	it('uses the live attachment list when an agent draft changes with the skill editor open', async () => {
		getSkillDetail.mockResolvedValue(
			makeDetail({ id: 'tone', name: 'Tone', scope: 'project', canEdit: true }),
		);
		const attached = ref([{ id: 'tone', name: 'Tone' }]);
		const { findByTestId } = renderModal({
			skillRefsEnabled: true,
			skill: savedSkill,
			skillId: 'tone',
			onRemove: vi.fn(),
			getAttachedSkills: () => attached.value,
		});

		const attachment = await findByTestId('agent-skill-attachment-switch');
		expect(attachment).toBeChecked();
		attached.value = [];
		await waitFor(() => expect(attachment).not.toBeChecked());
	});

	it('detaches a hub skill with the header switch and keeps the editor open', async () => {
		getSkillDetail.mockResolvedValue(
			makeDetail({ id: 'tone', name: 'Tone', scope: 'project', canEdit: true }),
		);
		const onRemove = vi.fn();
		const { getByTestId, findByRole, queryByTestId } = renderModal({
			realMenu: true,
			skillRefsEnabled: true,
			skill: savedSkill,
			skillId: 'tone',
			agentName: 'Darwin',
			onRemove,
		});

		const attachment = await findByRole('switch', {
			name: 'agents.builder.skills.menu.addToThisAgent',
		});
		expect(attachment).toBeChecked();
		expect(attachment.closest('header')).not.toBeNull();
		expect(attachment.closest('footer')).toBeNull();
		expect(queryByTestId('agent-skill-remove')).not.toBeInTheDocument();
		await flushPromises();
		await userEvent.click(getByTestId('agent-skill-header-menu'));
		expect(
			screen.queryByRole('menuitem', { name: 'agents.builder.skills.menu.delete' }),
		).not.toBeInTheDocument();
		await userEvent.keyboard('{Escape}');

		await userEvent.click(attachment);

		expect(onRemove).toHaveBeenCalledWith('tone');
		expect(queryByTestId('agent-skill-preview')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-create-save')).toBeInTheDocument();
		expect(mockedStore(useUIStore).closeModal).not.toHaveBeenCalled();
	});

	it('lists the agents and workflows of the skill under Dependencies', async () => {
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		const { getByTestId, queryByTestId } = renderModal({
			skill: {
				...savedSkill,
				instructions: 'Use [Send invoice](n8n://workflow/wf-1) to bill the user.',
			},
			skillId: 'tone',
			settings: {
				...settings,
				usedBy: {
					drafts: [
						{ agentId: 'a1', agentName: 'Billing bot', projectId: 'p1', version: 1, pinned: false },
					],
					pins: [{ agentId: 'a1', agentName: 'Billing bot', projectId: 'p1', version: 1 }],
					hiddenAgents: 2,
				},
			},
		});

		expect(getByTestId('agent-skill-menu-dependencies')).toBeInTheDocument();
		// A draft and a published version of the same agent show once.
		expect(getByTestId('agent-skill-dependency-agentUsage-a1')).toHaveTextContent('Billing bot');
		expect(getByTestId('agent-skill-dependency-workflowCall-wf-1')).toHaveTextContent(
			'Send invoice',
		);
		expect(queryByTestId('agent-skill-dependency-agentUsage-a2')).not.toBeInTheDocument();

		await userEvent.click(getByTestId('agent-skill-dependency-workflowCall-wf-1'));
		expect(resolveRoute).toHaveBeenCalledWith(
			expect.objectContaining({ params: { workflowId: 'wf-1' } }),
		);
		expect(open).toHaveBeenCalledWith('/settings/context/skills', '_blank');
		open.mockRestore();
	});

	it('hides Dependencies when no agent or workflow relates to the skill', () => {
		const { queryByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'tone',
			settings: { ...settings, usedBy: { drafts: [], pins: [], hiddenAgents: 0 } },
		});

		expect(queryByTestId('agent-skill-menu-dependencies')).not.toBeInTheDocument();
	});

	it('deletes a skill from the header menu in Settings', async () => {
		const onDelete = vi.fn();
		const { getByTestId, queryByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'tone',
			settings: { ...settings, onDelete },
		});

		expect(queryByTestId('agent-skill-attachment-switch')).not.toBeInTheDocument();
		await userEvent.click(getByTestId('agent-skill-menu-delete'));

		expect(onDelete).toHaveBeenCalledWith('tone');
	});

	it('disables delete when agents use the skill and gives the reason on hover', async () => {
		const { getByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'tone',
			settings: { ...settings, onDelete: vi.fn(), deleteDisabledReason: 'Used by 1 agent' },
		});

		expect(getByTestId('agent-skill-menu-delete')).toBeDisabled();
		// The reason is a tooltip, not a line under the label.
		expect(getByTestId('agent-skill-menu-delete')).toHaveTextContent(
			/^agents.builder.skills.menu.delete$/,
		);
		await userEvent.hover(getByTestId('agent-skill-menu-delete-reason'));
		expect(await screen.findByText('Used by 1 agent')).toBeInTheDocument();
	});

	it('moves the skill from the header menu through the move dialog', async () => {
		const onConfirm = vi.fn();
		const onMove = vi.fn().mockResolvedValue({ moved: true });
		const { getByTestId, getByRole, queryByTestId } = renderModal({
			realMenu: true,
			skill: savedSkill,
			skillId: 'tone',
			onConfirm,
			onMove,
			settings: {
				scopeOptions: [
					{ value: 'instance', label: 'Global', icon: 'globe' as const },
					{ value: 'project:p1', label: 'Marketing', icon: 'layers' as const },
				],
				initialScope: 'instance',
			},
		});

		await userEvent.click(getByTestId('agent-skill-header-menu'));
		await userEvent.click(getByRole('menuitem', { name: 'agents.builder.skills.menu.move' }));

		expect(getByTestId('skill-move-current-scope')).toHaveTextContent('Global');
		await userEvent.click(getByTestId('skill-move-option-project:p1'));
		// The move does not save the skill, and the editor stays open.
		await waitFor(() => expect(onMove).toHaveBeenCalledWith('project:p1'));
		expect(onConfirm).not.toHaveBeenCalled();
		expect(mockedStore(useUIStore).closeModal).not.toHaveBeenCalled();
		await waitFor(() => expect(queryByTestId('skill-move-dialog')).not.toBeInTheDocument());
		expect(getByTestId('agent-skill-scope-badge')).toHaveTextContent('Marketing');
	});

	it('moves a skill whose fields are empty, and keeps the edits unsaved', async () => {
		const onConfirm = vi.fn();
		const onMove = vi.fn().mockResolvedValue({ moved: true });
		const { getByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'tone',
			onConfirm,
			onMove,
			settings: {
				scopeOptions: [
					{ value: 'instance', label: 'Global', icon: 'globe' as const },
					{ value: 'project:p1', label: 'Marketing', icon: 'layers' as const },
				],
				initialScope: 'instance',
			},
		});

		await fireEvent.update(
			getByTestId('agent-skill-description-input').querySelector('input')!,
			'',
		);
		await moveScopeTo('Marketing');

		await waitFor(() => expect(onMove).toHaveBeenCalledWith('project:p1'));
		expect(onConfirm).not.toHaveBeenCalled();
		expect(getByTestId('agent-skill-description-input').querySelector('input')).toHaveValue('');
	});

	it('keeps the move dialog open and blocks the destination when the move fails', async () => {
		const onMove = vi
			.fn()
			.mockResolvedValue({ moved: false, reason: 'Marketing already has a skill with this name.' });
		const { getByTestId } = renderModal({
			skill: savedSkill,
			skillId: 'tone',
			onMove,
			settings: {
				scopeOptions: [
					{ value: 'instance', label: 'Global', icon: 'globe' as const },
					{ value: 'project:p1', label: 'Marketing', icon: 'layers' as const },
				],
				initialScope: 'instance',
			},
		});

		await moveScopeTo('Marketing');

		await waitFor(() => expect(getByTestId('skill-move-blocked')).toHaveTextContent('project:p1'));
		expect(getByTestId('skill-move-dialog')).toBeInTheDocument();
		expect(getByTestId('agent-skill-scope-badge')).toHaveTextContent('Global');
	});
});

describe('Skill updates while the editor is open', () => {
	it.each(['agent', 'settings'] as const)(
		'keeps the refreshed scope when saving content from %s',
		async (source) => {
			const initial = {
				...makeDetail({ id: 'tone', name: 'brand-voice', scope: 'project' }),
				skill: SAVED_SKILL,
				skillHash: 'hash-1',
			};
			getSkillDetail.mockResolvedValue(initial);
			listSkillVersions.mockResolvedValue([]);
			const onConfirm = vi.fn();
			const { getByTestId, getByRole, findByText, queryByText } = renderModal({
				skill: SAVED_SKILL,
				skillId: 'tone',
				skillHash: 'hash-1',
				skillRefsEnabled: true,
				canCreateInstanceSkills: true,
				onConfirm,
				settings:
					source === 'settings'
						? {
								latestVersion: 1,
								initialScope: 'project:p1',
								scopeOptions: [
									{ value: 'project:p1', label: 'Marketing', icon: 'layers' },
									{ value: 'instance', label: 'Global', icon: 'globe' },
								],
							}
						: undefined,
			});
			await flushPromises();
			getSkillDetail.mockResolvedValue({
				...initial,
				scope: 'instance',
				projectId: null,
				skillHash: 'hash-2',
				skill: { ...SAVED_SKILL, description: 'New saved description' },
			});
			window.dispatchEvent(new Event('focus'));
			expect(await findByText('agents.builder.skills.updates.available')).toBeVisible();
			await userEvent.click(getByRole('button', { name: 'agents.builder.skills.updates.refresh' }));
			await waitFor(() =>
				expect(queryByText('agents.builder.skills.updates.available')).not.toBeInTheDocument(),
			);
			expect(getByTestId('agent-skill-create-save')).toBeDisabled();
			await userEvent.type(
				getByTestId('agent-skill-description-input').querySelector('input')!,
				' and my edit',
			);
			await userEvent.click(getByTestId('agent-skill-create-save'));
			expect(onConfirm).toHaveBeenCalledWith(
				expect.objectContaining({
					skill: expect.objectContaining({ description: 'New saved description and my edit' }),
				}),
			);
			if (source === 'settings')
				expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ scope: 'instance' }));
			else
				expect(onConfirm).toHaveBeenCalledWith(
					expect.not.objectContaining({ availableTo: expect.anything() }),
				);
		},
	);
	it('refreshes an unchanged editor without a discard prompt and keeps it when refresh fails', async () => {
		const latest = {
			...makeDetail({ id: 'tone', name: 'Tone', scope: 'instance' }),
			skill: { ...SAVED_SKILL, description: 'New saved description' },
		};
		getSkillDetail.mockResolvedValue(latest);
		listSkillVersions.mockResolvedValue([]);
		const { getByTestId, getByRole, findByText, queryByText } = renderModal({
			skill: SAVED_SKILL,
			skillId: 'tone',
			settings: { latestVersion: 2 },
		});
		await flushPromises();
		window.dispatchEvent(new Event('focus'));
		expect(await findByText('agents.builder.skills.updates.available')).toBeVisible();
		const error = new Error('Offline');
		getSkillDetail.mockRejectedValueOnce(error);
		await userEvent.click(getByRole('button', { name: 'agents.builder.skills.updates.refresh' }));
		expect(showError).toHaveBeenCalledWith(error, 'settings.context.skills.error.loadOne');
		expect(getByTestId('agent-skill-description-input').querySelector('input')).toHaveValue(
			SAVED_SKILL.description,
		);
		expect(queryByText('agents.builder.skills.updates.discard.title')).not.toBeInTheDocument();
		await userEvent.click(getByRole('button', { name: 'agents.builder.skills.updates.refresh' }));
		await waitFor(() =>
			expect(getByTestId('agent-skill-description-input').querySelector('input')).toHaveValue(
				'New saved description',
			),
		);
		expect(queryByText('agents.builder.skills.updates.available')).not.toBeInTheDocument();
	});

	it('keeps a pinned version under its existing version controls', async () => {
		const { queryByText, getByTestId } = renderModal({
			skill: SAVED_SKILL,
			skillId: 'tone',
			latestVersion: 3,
			agentVersions: { draft: 1, published: 1, pinned: true },
			onUseLatestVersion: vi.fn(),
		});
		await flushPromises();
		window.dispatchEvent(new Event('focus'));
		await flushPromises();
		expect(queryByText('agents.builder.skills.updates.available')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-pinned-bar')).toBeVisible();
		expect(getSkillDetail).not.toHaveBeenCalled();
	});

	it.each(['refused', 'rejected'])(
		'keeps the draft and shows the newer version after a %s save',
		async (failure) => {
			getSkillDetail.mockResolvedValue({
				...makeDetail({ id: 'tone', name: 'Tone', scope: 'instance' }),
				latestVersion: 3,
				skill: { ...SAVED_SKILL, description: 'Saved by someone else' },
			});
			const onConfirm = vi.fn();
			if (failure === 'rejected') onConfirm.mockRejectedValue(new Error('Save failed'));
			else onConfirm.mockResolvedValue({ saved: false });
			const { getByTestId, findByText } = renderModal({
				skill: SAVED_SKILL,
				skillId: 'tone',
				onConfirm,
				settings: { latestVersion: 2 },
			});
			const description = getByTestId('agent-skill-description-input').querySelector('input')!;
			await userEvent.clear(description);
			await userEvent.type(description, 'My unsaved draft');
			await userEvent.click(getByTestId('agent-skill-create-save'));

			expect(await findByText('agents.builder.skills.updates.available')).toBeVisible();
			expect(description).toHaveValue('My unsaved draft');
			expect(useUIStore().closeModal).not.toHaveBeenCalled();
		},
	);

	it('keeps edits through review and cancellation, then loads the latest content after confirmation', async () => {
		const latest = {
			...makeDetail({ id: 'tone', name: 'brand-voice', scope: 'instance' }),
			skillHash: 'hash-3',
			latestVersion: 3,
			skill: { ...SAVED_SKILL, description: 'Saved by someone else' },
		};
		getSkillDetail.mockResolvedValue(latest);
		listSkillVersions.mockResolvedValue([{ id: 'v3', version: 3 }]);
		const onRefresh = vi.fn();
		const onConfirm = vi.fn();
		const { getByTestId, getByRole, findByRole, queryByText, findByText } = renderModal({
			skill: SAVED_SKILL,
			skillId: 'tone',
			onRefresh,
			onConfirm,
			settings: { latestVersion: 2 },
		});
		const description = () => getByTestId('agent-skill-description-input').querySelector('input')!;
		await userEvent.clear(description());
		await userEvent.type(description(), 'My unsaved draft');
		window.dispatchEvent(new Event('focus'));
		expect(await findByText('agents.builder.skills.updates.available')).toBeVisible();
		expect(getByTestId('agent-skill-create-save')).toBeDisabled();

		await userEvent.click(getByRole('button', { name: 'agents.builder.skills.updates.review' }));
		expect(await findByText('agents.builder.skills.updates.comparison')).toBeVisible();
		expect(
			getByRole('button', { name: 'agents.builder.skills.updates.keepEditing' }),
		).toBeVisible();
		await userEvent.click(
			getByRole('button', { name: 'agents.builder.skills.updates.keepEditing' }),
		);
		expect(description()).toHaveValue('My unsaved draft');

		await userEvent.click(getByRole('button', { name: 'agents.builder.skills.updates.refresh' }));
		await userEvent.click(
			await findByRole('button', { name: 'agents.builder.skills.updates.keepEditing' }),
		);
		expect(description()).toHaveValue('My unsaved draft');
		expect(onRefresh).not.toHaveBeenCalled();

		await userEvent.click(getByRole('button', { name: 'agents.builder.skills.updates.refresh' }));
		await userEvent.click(
			await findByRole('button', { name: 'agents.builder.skills.updates.discard.confirm' }),
		);
		await waitFor(() => expect(description()).toHaveValue('Saved by someone else'));
		expect(onRefresh).toHaveBeenCalledWith(latest);
		expect(queryByText('agents.builder.skills.updates.available')).not.toBeInTheDocument();
		expect(onConfirm).not.toHaveBeenCalled();
		await userEvent.type(description(), ' with my next edit');
		await userEvent.click(getByTestId('agent-skill-create-save'));
		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				baseSkillHash: 'hash-3',
				skill: expect.objectContaining({ description: 'Saved by someone else with my next edit' }),
			}),
		);
	});
});

describe('Versions panel', () => {
	const latest = { name: 'Tone', description: 'Writing style', instructions: 'Be brief.' };
	const old = { name: 'Tone', description: 'Old style', instructions: 'Be long.' };
	const settings = {
		scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' as const }],
		initialScope: 'instance',
		latestVersion: 2,
	};
	const author = { id: 'u1', email: 'ana@acme.test', firstName: 'Ana', lastName: 'Lima' };

	beforeEach(() => {
		listSkillVersions.mockResolvedValue([
			{ id: 'v2', version: 2, createdBy: author, createdAt: '2026-10-27T11:07:00.000Z' },
			{ id: 'v1', version: 1, createdBy: null, createdAt: '2026-10-20T11:07:00.000Z' },
		]);
		getSkillVersion.mockResolvedValue({
			id: 'v1',
			version: 1,
			createdBy: author,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: old,
		});
	});

	it('shows the latest version in the header and toggles the panel', async () => {
		const { findByTestId, queryByTestId } = renderModal({
			skill: latest,
			skillId: 'tone',
			settings,
		});

		const button = await findByTestId('agent-skill-versions-button');
		expect(button).toHaveTextContent('agents.builder.skills.versions.number 2');
		expect(queryByTestId('skill-version-timeline')).not.toBeInTheDocument();

		await userEvent.click(button);

		expect(await findVersionRow(2)).toHaveTextContent('agents.builder.skills.versions.latest');
		expect(await findVersionRow(1)).toHaveTextContent('agents.builder.skills.versions.unknownUser');
	});

	it('opens an older version read-only and goes back with Done', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: latest,
			skillId: 'tone',
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionRow(1));

		expect(await findByTestId('agent-skill-viewing-version')).toHaveTextContent('Ana Lima');
		expect(getByTestId('agent-skill-description-text')).toHaveTextContent('Old style');
		expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();
		expect(queryByTestId('agent-modal-cancel')).not.toBeInTheDocument();
		expect(getSkillVersion).toHaveBeenCalledWith(expect.anything(), 'tone', 1);

		await userEvent.click(getByTestId('agent-skill-version-done'));

		expect(queryByTestId('agent-skill-viewing-version')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-create-save')).toBeInTheDocument();
	});

	it('resets selectedPath to SKILL.md when leaving an older version that had a removed reference open', async () => {
		const removedRef = { path: 'references/old-only.md', content: 'Old reference.' };
		getSkillVersion.mockResolvedValue({
			id: 'v1',
			version: 1,
			createdBy: author,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: { ...old, references: [removedRef] },
		});
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: { ...latest, references: [] },
			skillId: 'tone',
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionRow(1));
		await userEvent.click(
			await findByTestId('agent-skill-reference-nav-item-references-old-only-md'),
		);
		expect(await findByTestId('agent-skill-reference-text')).toHaveTextContent('Old reference.');

		await userEvent.click(getByTestId('agent-skill-version-done'));

		expect(queryByTestId('agent-skill-viewing-version')).not.toBeInTheDocument();
		expect(await findByTestId('agent-skill-instructions-editor')).toBeInTheDocument();
	});

	it('removes Restore while a newer saved version needs a refresh', async () => {
		const { findByTestId, queryByTestId, findByText, queryAllByRole } = renderModal({
			skill: latest,
			skillId: 'tone',
			skillHash: 'hash-2',
			settings: { ...settings, initialVersionsOpen: true },
		});
		await userEvent.click(await findVersionRow(1));
		expect(await findByTestId('agent-skill-version-restore')).toBeVisible();
		getSkillDetail.mockResolvedValue({
			...makeDetail({ id: 'tone', name: 'Tone', scope: 'instance' }),
			skill: { ...latest, description: 'New description' },
			skillHash: 'hash-3',
			latestVersion: 3,
		});
		window.dispatchEvent(new Event('focus'));
		expect(await findByText('agents.builder.skills.updates.available')).toBeVisible();
		expect(queryByTestId('agent-skill-version-restore')).not.toBeInTheDocument();
		expect(
			queryAllByRole('button', { name: 'agents.builder.skills.versions.restore' }),
		).toHaveLength(0);
	});

	it('uses the current skill hash to restore and then edit a detached skill', async () => {
		getSkillDetail.mockResolvedValue(makeDetail({ id: 'tone', name: 'Tone', scope: 'project' }));
		const onConfirm = vi.fn().mockResolvedValue({
			saved: true,
			skillId: 'tone',
			skillHash: 'restored-hash',
		});
		const { findByTestId, getByTestId } = renderModal({
			skill: latest,
			skillId: 'tone',
			skillRefsEnabled: true,
			getAttachedSkills: () => [],
			onConfirm,
			onRemove: vi.fn(),
			latestVersion: 2,
		});

		await userEvent.click(await findByTestId('agent-skill-versions-button'));
		await userEvent.click(await findVersionRow(1));
		await userEvent.click(await findByTestId('agent-skill-version-restore'));
		expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ baseSkillHash: 'hash' }));

		const input = getByTestId('agent-skill-description-input').querySelector('input')!;
		await userEvent.type(input, ' revised');
		await userEvent.click(getByTestId('agent-skill-create-save'));
		expect(onConfirm).toHaveBeenLastCalledWith(
			expect.objectContaining({ baseSkillHash: 'restored-hash' }),
		);
	});

	it('saves an older version as a new version and keeps the editor open on it', async () => {
		const onConfirm = vi.fn();
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: latest,
			skillId: 'tone',
			onConfirm,
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionRow(1));
		listSkillVersions.mockResolvedValue([
			{ id: 'v3', version: 3, createdBy: author, createdAt: '2026-10-28T11:07:00.000Z' },
			{ id: 'v2', version: 2, createdBy: author, createdAt: '2026-10-27T11:07:00.000Z' },
			{ id: 'v1', version: 1, createdBy: null, createdAt: '2026-10-20T11:07:00.000Z' },
		]);
		await userEvent.click(await findByTestId('agent-skill-version-restore'));

		await waitFor(() =>
			expect(onConfirm).toHaveBeenCalledWith({ id: 'tone', skill: old, restoredFrom: 1 }),
		);
		expect(await findVersionRow(3)).toHaveTextContent('agents.builder.skills.versions.latest');
		expect(useUIStore().closeModal).not.toHaveBeenCalled();
		expect(queryByTestId('agent-skill-viewing-version')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-versions-button')).toHaveTextContent(
			'agents.builder.skills.versions.number 3',
		);
		expect(getByTestId('agent-skill-description-input').querySelector('input')!).toHaveValue(
			'Old style',
		);
		// The restored content is the saved state, so there is nothing to save.
		expect(getByTestId('agent-skill-create-save')).toBeDisabled();
	});

	it('shows SKILL.md after a restore, even when the restored skill has the open file', async () => {
		const guide = { path: 'references/guide.md', content: 'Read this.' };
		getSkillVersion.mockResolvedValue({
			id: 'v1',
			version: 1,
			createdBy: author,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: { ...old, references: [guide] },
		});
		const { findByTestId, queryByTestId } = renderModal({
			skill: { ...latest, references: [guide] },
			skillId: 'tone',
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionRow(1));
		await userEvent.click(await findByTestId('agent-skill-reference-nav-item-references-guide-md'));
		expect(await findByTestId('agent-skill-reference-text')).toBeInTheDocument();

		await userEvent.click(await findByTestId('agent-skill-version-restore'));

		expect(await findByTestId('agent-skill-instructions-editor')).toBeInTheDocument();
		expect(queryByTestId('agent-skill-reference-editor')).not.toBeInTheDocument();
	});

	it('stays on the older version when the restore save fails', async () => {
		const onConfirm = vi.fn().mockResolvedValue({ saved: false });
		const { findByTestId } = renderModal({
			skill: latest,
			skillId: 'tone',
			onConfirm,
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionRow(1));
		await userEvent.click(await findByTestId('agent-skill-version-restore'));

		await waitFor(() => expect(onConfirm).toHaveBeenCalled());
		expect(await findByTestId('agent-skill-viewing-version')).toBeInTheDocument();
		expect(listSkillVersions).toHaveBeenCalledTimes(1);
		expect(useUIStore().closeModal).not.toHaveBeenCalled();
	});

	it('lets a read-only user open older versions but not restore them', async () => {
		const { findByTestId, queryByTestId } = renderModal({
			skill: latest,
			skillId: 'tone',
			settings: { ...settings, readOnly: true, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionRow(1));

		expect(await findByTestId('agent-skill-viewing-version')).toBeInTheDocument();
		expect(queryByTestId('agent-skill-version-restore')).not.toBeInTheDocument();
	});

	it('loads the version list only when the panel opens', async () => {
		const { findByTestId } = renderModal({ skill: latest, skillId: 'tone', settings });

		const button = await findByTestId('agent-skill-versions-button');
		expect(listSkillVersions).not.toHaveBeenCalled();

		await userEvent.click(button);

		await waitFor(() => expect(listSkillVersions).toHaveBeenCalledWith(expect.anything(), 'tone'));
	});

	it('has no versions for a new skill', () => {
		const { queryByTestId } = renderModal({ settings });

		expect(queryByTestId('agent-skill-versions-button')).not.toBeInTheDocument();
	});
});

describe('Compare mode', () => {
	const settings = {
		scopeOptions: [{ value: 'instance', label: 'Global', icon: 'globe' as const }],
		initialScope: 'instance',
		latestVersion: 2,
	};
	const v1 = { name: 'research-sources', description: 'Cite the source.', instructions: 'Read.' };
	const v2 = { name: 'research-search', description: 'Cite the evidence.', instructions: 'Read.' };

	beforeEach(() => {
		listSkillVersions.mockResolvedValue([
			{ id: 'v2', version: 2, createdBy: null, createdAt: '2026-10-27T11:07:00.000Z' },
			{ id: 'v1', version: 1, createdBy: null, createdAt: '2026-10-20T11:07:00.000Z' },
		]);
		getSkillVersion.mockImplementation(async (_context: unknown, _id: string, version: number) => ({
			id: `v${version}`,
			version,
			createdBy: null,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: version === 1 ? v1 : v2,
		}));
	});

	it('shows no outside-project warning while it compares versions', async () => {
		mockedStore(usePostHog).isVariantEnabled = vi.fn(
			(name: string, variant: string) =>
				name === WORKFLOWS_IN_SKILLS_EXPERIMENT.name &&
				variant === WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
		);
		mockedStore(useWorkflowsListStore).searchWorkflows = vi
			.fn()
			.mockResolvedValue(callableWorkflows(['wf1', 'wf2']));
		const mentioning = (skill: AgentSkill) => ({
			...skill,
			instructions: `${skill.instructions} Run [Archive](n8n://workflow/wf2).`,
		});
		getSkillVersion.mockImplementation(async (_context: unknown, _id: string, version: number) => ({
			id: `v${version}`,
			version,
			createdBy: null,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: mentioning(version === 1 ? v1 : v2),
		}));
		getAgentSkillWorkflowAccess.mockResolvedValue({ outsideProjectWorkflowIds: ['wf2'] });
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: mentioning(v2),
			skillId: 'tone',
			skillRefsEnabled: true,
			latestVersion: 2,
		});

		expect(await findByTestId('agent-skill-workflow-warnings')).toBeInTheDocument();

		await userEvent.click(getByTestId('agent-skill-versions-button'));
		await userEvent.click(await findVersionCompare(1));

		expect(await findByTestId('skill-version-diff')).toBeInTheDocument();
		expect(getByTestId('agent-skill-workflow-item')).toHaveTextContent('Archive');
		expect(queryByTestId('agent-skill-workflow-warnings')).not.toBeInTheDocument();
	});

	it('shows no outside-project warning while it shows a different version', async () => {
		mockedStore(usePostHog).isVariantEnabled = vi.fn(
			(name: string, variant: string) =>
				name === WORKFLOWS_IN_SKILLS_EXPERIMENT.name &&
				variant === WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
		);
		mockedStore(useWorkflowsListStore).searchWorkflows = vi
			.fn()
			.mockResolvedValue(callableWorkflows(['wf1', 'wf2']));
		const mentioning = (skill: AgentSkill) => ({
			...skill,
			instructions: `${skill.instructions} Run [Archive](n8n://workflow/wf2).`,
		});
		getSkillVersion.mockImplementation(async (_context: unknown, _id: string, version: number) => ({
			id: `v${version}`,
			version,
			createdBy: null,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: mentioning(version === 1 ? v1 : v2),
		}));
		getAgentSkillWorkflowAccess.mockResolvedValue({ outsideProjectWorkflowIds: ['wf2'] });
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: mentioning(v2),
			skillId: 'tone',
			skillRefsEnabled: true,
			latestVersion: 2,
		});

		expect(await findByTestId('agent-skill-workflow-warnings')).toBeInTheDocument();

		await userEvent.click(getByTestId('agent-skill-versions-button'));
		await userEvent.click(await findVersionRow(1));

		expect(await findByTestId('agent-skill-viewing-version')).toBeInTheDocument();
		expect(queryByTestId('agent-skill-workflow-warnings')).not.toBeInTheDocument();

		await userEvent.click(getByTestId('agent-skill-version-done'));

		expect(await findByTestId('agent-skill-workflow-warnings')).toBeInTheDocument();
	});

	it('compares a version from the panel with the version the editor shows, and leaves with Done', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: v2,
			skillId: 'tone',
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionCompare(1));

		expect(await findByTestId('skill-version-diff')).toBeInTheDocument();
		expect(getSkillVersion).toHaveBeenCalledWith(expect.anything(), 'tone', 1);
		expect(getSkillVersion).toHaveBeenCalledWith(expect.anything(), 'tone', 2);
		expect(getByTestId('agent-skill-compare-bar')).toBeInTheDocument();
		expect(getByTestId('skill-version-diff-name')).toHaveTextContent('research-sources');
		expect(getByTestId('skill-version-diff-name')).toHaveTextContent('research-search');
		expect(getByTestId('skill-version-diff-instructions')).not.toHaveTextContent('−');
		// The footer is hidden while comparing.
		expect(queryByTestId('agent-skill-create-save')).not.toBeInTheDocument();

		await userEvent.click(getByTestId('agent-skill-compare-done'));

		expect(queryByTestId('agent-skill-compare-bar')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-create-save')).toBeInTheDocument();
	});
	it('returns to the latest version with Done when the user compared from an older one', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: v2,
			skillId: 'tone',
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionRow(1));
		expect(await findByTestId('agent-skill-viewing-version')).toBeInTheDocument();
		await userEvent.click(versionCompare(2));
		await userEvent.click(await findByTestId('agent-skill-compare-done'));

		expect(queryByTestId('agent-skill-viewing-version')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-create-save')).toBeInTheDocument();
	});

	it('resets selectedPath to SKILL.md when leaving compare mode from a removed reference', async () => {
		const removedRef = { path: 'references/old-only.md', content: 'Old reference.' };
		getSkillVersion.mockImplementation(async (_context: unknown, _id: string, version: number) => ({
			id: `v${version}`,
			version,
			createdBy: null,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: version === 1 ? { ...v1, references: [removedRef] } : { ...v2, references: [] },
		}));
		const { findByTestId, getByTestId, queryByTestId } = renderModal({
			skill: { ...v2, references: [] },
			skillId: 'tone',
			settings: { ...settings, initialVersionsOpen: true },
		});

		await userEvent.click(await findVersionCompare(1));
		expect(await findByTestId('skill-version-diff')).toBeInTheDocument();
		await userEvent.click(
			await findByTestId('agent-skill-reference-nav-item-references-old-only-md'),
		);
		await userEvent.click(getByTestId('agent-skill-compare-done'));

		expect(queryByTestId('agent-skill-compare-bar')).not.toBeInTheDocument();
		expect(await findByTestId('agent-skill-instructions-editor')).toBeInTheDocument();
	});
});

describe('Versions in the agent builder', () => {
	const skill = { name: 'Tone', description: 'Writing style', instructions: 'Be brief.' };
	const old = { name: 'Tone', description: 'Old style', instructions: 'Be long.' };

	beforeEach(() => {
		getSkillDetail.mockResolvedValue(makeDetail({ id: 'tone', name: 'Tone', scope: 'project' }));
		listSkillVersions.mockResolvedValue([
			{ id: 'id-3', version: 3, createdBy: null, createdAt: '2026-10-27T11:07:00.000Z' },
			{ id: 'id-2', version: 2, createdBy: null, createdAt: '2026-10-25T11:07:00.000Z' },
			{ id: 'id-1', version: 1, createdBy: null, createdAt: '2026-10-20T11:07:00.000Z' },
		]);
		getSkillVersion.mockImplementation(async (_context: unknown, _id: string, version: number) => ({
			id: `id-${version}`,
			version,
			createdBy: null,
			createdAt: '2026-10-20T11:07:00.000Z',
			skill: old,
		}));
	});

	function renderBuilder(agentVersions: {
		draft: number;
		published: number | null;
		pinned: boolean;
	}) {
		const onUseVersion = vi.fn();
		const onUseLatestVersion = vi.fn();
		const result = renderModal({
			skillRefsEnabled: true,
			skill,
			skillId: 'tone',
			agentName: 'Darwin',
			latestVersion: 3,
			agentVersions,
			onUseVersion,
			onUseLatestVersion,
			onRemove: vi.fn(),
		});
		return { ...result, onUseVersion, onUseLatestVersion };
	}

	it('says the agent follows the latest version and marks the draft and published versions', async () => {
		const { findByTestId } = renderBuilder({ draft: 3, published: 2, pinned: false });

		const button = await findByTestId('agent-skill-versions-button');
		expect(button).toHaveTextContent('agents.builder.skills.versions.usingLatest 3');
		await userEvent.click(button);

		expect(await findVersionRow(2)).toHaveTextContent(
			'agents.builder.skills.versions.inPublishedAgent',
		);
		expect(versionRow(3)).not.toHaveTextContent('agents.builder.skills.versions.inPublishedAgent');
	});

	it('gives one version both notes when the pinned draft and the published agent run it', async () => {
		const { findByTestId } = renderBuilder({ draft: 2, published: 2, pinned: true });

		await userEvent.click(await findByTestId('agent-skill-versions-button'));

		const row = await findVersionRow(2);
		expect(row).toHaveTextContent('agents.builder.skills.versions.inPublishedAgent');
		expect(row).toHaveTextContent('agents.builder.skills.versions.inAgentDraft');
		expect(versionRow(3)).not.toHaveTextContent(
			/agents\.builder\.skills\.versions\.(inPublishedAgent|inAgentDraft)/,
		);
	});

	it('marks no version as published for an agent that is not published', async () => {
		const { findByTestId, getByTestId } = renderBuilder({
			draft: 3,
			published: null,
			pinned: false,
		});

		await userEvent.click(await findByTestId('agent-skill-versions-button'));
		await findVersionRow(1);

		expect(getByTestId('skill-version-timeline')).not.toHaveTextContent(
			'agents.builder.skills.versions.inPublishedAgent',
		);
	});

	it('hides agent version actions while detached and restores them on reattachment', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderBuilder({
			draft: 3,
			published: 2,
			pinned: false,
		});

		await userEvent.click(await findByTestId('agent-skill-attachment-switch'));
		await userEvent.click(getByTestId('agent-skill-versions-button'));
		await userEvent.click(await findVersionRow(2));
		await findByTestId('agent-skill-viewing-version');

		expect(queryByTestId('agent-skill-version-use')).not.toBeInTheDocument();
		expect(queryByTestId('skill-version-use-latest')).not.toBeInTheDocument();
		expect(
			screen.queryByText('agents.builder.skills.versions.useIn Darwin'),
		).not.toBeInTheDocument();
		await userEvent.click(getByTestId('agent-skill-attachment-switch'));
		expect(getByTestId('agent-skill-version-use')).toBeVisible();
	});

	it('keeps the pinned version read-only without agent actions while detached', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderBuilder({
			draft: 1,
			published: 1,
			pinned: true,
		});

		await userEvent.click(await findByTestId('agent-skill-attachment-switch'));

		expect(queryByTestId('agent-skill-pinned-use-latest')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-versions-button')).toHaveTextContent(
			'agents.builder.skills.versions.number 1',
		);
		expect(getByTestId('agent-skill-instructions-text')).toHaveTextContent('Be brief.');
	});

	it('hides Move while detached and restores it on reattachment', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderBuilder({
			draft: 3,
			published: null,
			pinned: false,
		});
		await findByTestId('agent-skill-menu-move');
		await userEvent.click(getByTestId('agent-skill-attachment-switch'));
		expect(queryByTestId('agent-skill-menu-move')).not.toBeInTheDocument();
		expect(queryByTestId('agent-skill-menu-change-scope')).not.toBeInTheDocument();
		await userEvent.click(getByTestId('agent-skill-attachment-switch'));
		expect(getByTestId('agent-skill-menu-move')).toBeInTheDocument();
	});

	it('pins the agent to a version from the row menu', async () => {
		const { findByTestId, onUseVersion } = renderBuilder({ draft: 3, published: 2, pinned: false });

		await userEvent.click(await findByTestId('agent-skill-versions-button'));
		await findVersionRow(1);
		await userEvent.click(
			[...document.querySelectorAll('button')].find(
				(button) => button.textContent?.trim() === 'agents.builder.skills.versions.useIn Darwin',
			)!,
		);

		await waitFor(() =>
			expect(onUseVersion).toHaveBeenCalledWith('tone', expect.objectContaining({ id: 'id-2' })),
		);
	});

	it('shows a pinned skill read-only and goes back to the latest version from the bar', async () => {
		const { findByTestId, getByTestId, queryByTestId, onUseLatestVersion } = renderBuilder({
			draft: 1,
			published: 1,
			pinned: true,
		});

		expect(await findByTestId('agent-skill-versions-button')).toHaveTextContent(
			'agents.builder.skills.versions.usingVersion 1',
		);
		expect(await findByTestId('agent-skill-pinned-bar')).toHaveTextContent(
			'agents.builder.skills.versions.pinned Darwin 1',
		);
		// The line over the form takes the color of the warning strip.
		expect(getByTestId('agent-skill-modal')).toHaveAttribute('data-header-divider-tone', 'warning');
		expect(await findByTestId('agent-skill-instructions-text')).toHaveTextContent('Be brief.');
		expect(queryByTestId('agent-skill-instructions-editor')).not.toBeInTheDocument();
		expect(getByTestId('agent-skill-create-save')).toBeDisabled();

		await userEvent.click(await findByTestId('agent-skill-pinned-use-latest'));

		expect(onUseLatestVersion).toHaveBeenCalledWith('tone');
	});

	it('lets a pinned agent open the latest version and compare against the pinned one', async () => {
		const { findByTestId, getByTestId } = renderBuilder({ draft: 1, published: 1, pinned: true });

		await userEvent.click(await findByTestId('agent-skill-versions-button'));
		await userEvent.click(await findVersionRow(3));

		// The latest version is not the one on screen, so the row opens it.
		expect(await findByTestId('agent-skill-viewing-version')).toHaveTextContent(
			'agents.builder.skills.versions.viewingLatest 3',
		);
		expect(getSkillVersion).toHaveBeenCalledWith(expect.anything(), 'tone', 3);
		// Saving the latest again makes no new version, so there is no Restore.
		expect(getByTestId('agent-skill-version-done')).toBeInTheDocument();
		expect(document.querySelector('[data-testid="agent-skill-version-restore"]')).toBeNull();

		await userEvent.click(getByTestId('agent-skill-version-done'));
		await userEvent.click(await findVersionCompare(2));

		// The second side of the compare is the pinned version on screen, not the latest.
		await waitFor(() => expect(getSkillVersion).toHaveBeenCalledWith(expect.anything(), 'tone', 1));
		expect(getByTestId('agent-skill-compare-from')).toHaveTextContent('1');
	});

	it('asks before a pin drops unsaved edits, and pins only when the user agrees', async () => {
		const { findByTestId, getByTestId, onUseVersion } = renderBuilder({
			draft: 3,
			published: 2,
			pinned: false,
		});
		await fireEvent.update(
			(await findByTestId('agent-skill-description-input')).querySelector('input')!,
			'Writing style, edited',
		);
		await userEvent.click(getByTestId('agent-skill-versions-button'));

		confirmSpy.mockResolvedValueOnce('cancel');
		await userEvent.click(await findByTestId('skill-version-use-latest'));
		await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
		expect(onUseVersion).not.toHaveBeenCalled();

		confirmSpy.mockResolvedValueOnce('confirm');
		await userEvent.click(getByTestId('skill-version-use-latest'));
		await waitFor(() =>
			expect(onUseVersion).toHaveBeenCalledWith('tone', expect.objectContaining({ id: 'id-3' })),
		);
	});

	it('pins the version the agent uses when the Use latest switch is turned off', async () => {
		const { findByTestId, onUseVersion } = renderBuilder({ draft: 3, published: 2, pinned: false });

		await userEvent.click(await findByTestId('agent-skill-versions-button'));
		await userEvent.click(await findByTestId('skill-version-use-latest'));

		await waitFor(() =>
			expect(onUseVersion).toHaveBeenCalledWith('tone', expect.objectContaining({ id: 'id-3' })),
		);
	});
});
