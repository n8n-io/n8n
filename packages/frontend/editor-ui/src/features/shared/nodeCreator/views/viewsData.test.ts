import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import {
	ADD_EMPTY_GROUP_NODE_CREATOR_ITEM,
	AI_CATEGORY_AGENTS,
	AI_CATEGORY_CHAINS,
	MESSAGE_AN_AGENT_NODE_TYPE,
	DEFAULT_SUBCATEGORY,
	OTHER_TRIGGER_NODES_SUBCATEGORY,
	SCHEDULE_TRIGGER_NODE_TYPE,
} from '@/app/constants';
import type { INodeTypeDescription } from 'n8n-workflow';
import { MANUAL_TRIGGER_NODE_TYPE } from 'n8n-workflow';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	AIView,
	HitlToolView,
	isNodeViewItem,
	isNodeViewSection,
	RegularView,
	TriggerView,
} from './viewsData';
import { mockNodeTypeDescription } from '@/__tests__/mocks';
import { useTemplatesStore } from '@/features/workflows/templates/templates.store';
import type { SimplifiedNodeType } from '@/Interface';
<<<<<<< HEAD
=======
import { useTriggerPickerScheduleFirstStore } from '@/experiments/triggerPickerScheduleFirst/stores/triggerPickerScheduleFirst.store'; // Experiment cleanup (P-GROX-1969 trigger picker schedule first)
import { getNodeIconSize } from '@/app/utils/nodeIcon';
>>>>>>> 29e0c4cc6 (feat(editor): Add trigger picker schedule first experiment (no-changelog) (#47120))

const getNodeType = vi.fn();
const isNodeTypeModuleDisabled = vi.fn();

const messageAnAgentNode = mockNodeTypeDescription({
	name: MESSAGE_AN_AGENT_NODE_TYPE,
	displayName: 'Message an Agent',
	codex: { subcategories: { AI: [AI_CATEGORY_AGENTS] } },
});

const otherNodes = (
	[
		{ name: MANUAL_TRIGGER_NODE_TYPE },
		{
			name: 'agentHidden',
			description: 'example mock agent node',
			hidden: true,
			codex: { subcategories: { AI: [AI_CATEGORY_AGENTS] } },
		},
		{
			name: 'agent',
			description: 'example mock agent node',
			codex: { subcategories: { AI: [AI_CATEGORY_AGENTS] } },
		},
		{
			name: 'chainHidden',
			description: 'example mock chain node',
			hidden: true,
			codex: { subcategories: { AI: [AI_CATEGORY_CHAINS] } },
		},
		{
			name: 'chain',
			description: 'example mock chain node',
			codex: { subcategories: { AI: [AI_CATEGORY_CHAINS] } },
		},
	] as Array<Partial<INodeTypeDescription>>
).map(mockNodeTypeDescription);

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: vi.fn(() => ({
		getNodeType,
		allLatestNodeTypes: [...otherNodes, messageAnAgentNode],
		isNodeTypeModuleDisabled,
		getAllNodeTypes: vi.fn().mockReturnValue({
			nodeTypes: {},
			init: async () => {},
			getByNameAndVersion: () => undefined,
		}),
	})),
}));

describe('viewsData', () => {
	// `restoreMocks` restores spies before each test, so re-establish them per-test.
	beforeEach(() => {
		setActivePinia(createTestingPinia());

		const templatesStore = useTemplatesStore();

		vi.spyOn(templatesStore, 'websiteTemplateRepositoryParameters', 'get').mockImplementation(
			() => new URLSearchParams({ test: 'value' }),
		);
		vi.spyOn(templatesStore, 'constructTemplateRepositoryURL').mockImplementation(
			(params) => `template-repository-url.n8n.io?${params.toString()}`,
		);
		getNodeType.mockImplementation((nodeName: string) => {
			if (nodeName === MESSAGE_AN_AGENT_NODE_TYPE) {
				return messageAnAgentNode;
			}

			return null;
		});
		isNodeTypeModuleDisabled.mockReturnValue(false);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('AIView', () => {
		test('should return the AI view', () => {
			expect(AIView([])).toMatchSnapshot();
		});

		test('should list Message an Agent first among the agent nodes', () => {
			const result = AIView([]);
			const messageAgentItem = result.items.find((item) => item.key === MESSAGE_AN_AGENT_NODE_TYPE);

			expect(messageAgentItem).toBeDefined();

			const agentItem = result.items.find((item) => item.key === 'agent');
			const messageIdx = result.items.indexOf(messageAgentItem!);
			const agentIdx = result.items.indexOf(agentItem!);
			expect(messageIdx).toBeLessThan(agentIdx);
		});

		test('should not include Message an Agent node when its module is disabled', () => {
			isNodeTypeModuleDisabled.mockImplementation(
				(nodeType: string) => nodeType === MESSAGE_AN_AGENT_NODE_TYPE,
			);

			const result = AIView([]);
			const messageAgentItem = result.items.find((item) => item.key === MESSAGE_AN_AGENT_NODE_TYPE);

			expect(messageAgentItem).toBeUndefined();
		});

		test('should include the AI templates callout by default', () => {
			const result = AIView([]);

			expect(result.items.some((item) => item.key === 'ai_templates_root')).toBe(true);
		});

		test('should not include the AI templates callout in canvas-only mode', () => {
			const settingsStore = useSettingsStore();
			vi.spyOn(settingsStore, 'isCanvasOnly', 'get').mockReturnValue(true);

			const result = AIView([]);

			expect(result.items.some((item) => item.key === 'ai_templates_root')).toBe(false);
		});

		test('should not mutate the shared template repository parameters', () => {
			const templatesStore = useTemplatesStore();
			const sharedParams = new URLSearchParams({ test: 'value' });
			vi.spyOn(templatesStore, 'websiteTemplateRepositoryParameters', 'get').mockReturnValue(
				sharedParams,
			);

			AIView([]);
			AIView([]);

			expect(sharedParams.has('utm_user_role')).toBe(false);

			const [lastCallParams] = vi
				.mocked(templatesStore.constructTemplateRepositoryURL)
				.mock.calls.at(-1)!;
			expect(lastCallParams.toString()).toBe('test=value&utm_user_role=AdvancedAI');
		});
	});

	describe('HitlToolView', () => {
		test('should filter and return only HITL tool nodes', () => {
			const hitlToolNode = mockNodeTypeDescription({
				name: 'slackHitlTool',
				displayName: 'Slack',
			});
			const regularNode = mockNodeTypeDescription({
				name: 'regularNode',
				displayName: 'Regular Node',
			});

			const nodes: SimplifiedNodeType[] = [hitlToolNode, regularNode] as SimplifiedNodeType[];

			const result = HitlToolView(nodes);
			const [item] = result.items.filter(isNodeViewItem);

			expect(result.items).toHaveLength(1);
			expect(item.properties.name).toBe('slackHitlTool');
			expect(item.properties.displayName).toBe('Slack');
		});

		test('should sort HITL tool nodes by displayName alphabetically', () => {
			const emailNode = mockNodeTypeDescription({
				name: 'emailSendHitlTool',
				displayName: 'Email',
			});
			const slackNode = mockNodeTypeDescription({
				name: 'slackHitlTool',
				displayName: 'Slack',
			});
			const discordNode = mockNodeTypeDescription({
				name: 'discordHitlTool',
				displayName: 'Discord',
			});

			const nodes: SimplifiedNodeType[] = [
				emailNode,
				slackNode,
				discordNode,
			] as SimplifiedNodeType[];

			const result = HitlToolView(nodes);
			const items = result.items.filter(isNodeViewItem);

			expect(result.items).toHaveLength(3);
			expect(items[0].properties.displayName).toBe('Discord');
			expect(items[1].properties.displayName).toBe('Email');
			expect(items[2].properties.displayName).toBe('Slack');
		});

		test('should return correct view structure with title and nodeIcon', () => {
			const hitlToolNode = mockNodeTypeDescription({
				name: 'testHitlTool',
				displayName: 'Test',
			});

			const nodes: SimplifiedNodeType[] = [hitlToolNode] as SimplifiedNodeType[];

			const result = HitlToolView(nodes);

			expect(result.value).toBe('HITL');
			expect(result.title).toBeDefined();
			expect(result.nodeIcon).toEqual({
				type: 'icon',
				name: 'badge-check',
			});
			expect(result.items).toHaveLength(1);
		});
	});

	describe('RegularView', () => {
		test('offers add-trigger and group actions after the node categories', () => {
			const result = RegularView([]);
			const triggerSection = result.items.at(-2);
			const groupItem = result.items.at(-1);

			expect(triggerSection && isNodeViewSection(triggerSection)).toBe(true);
			if (!triggerSection || !isNodeViewSection(triggerSection)) return;
			expect(triggerSection.hideHeader).toBe(true);
			expect(triggerSection.children[0].uuid).toBe('additional-workflow-elements-trigger');
			expect(triggerSection.children[0].key).toBe('Trigger');
			expect(groupItem?.key).toBe(ADD_EMPTY_GROUP_NODE_CREATOR_ITEM);
			expect(groupItem?.type).toBe('command');
			if (!groupItem || !isNodeViewItem(groupItem)) return;
			expect(groupItem.properties).toMatchObject({
				title: 'Group',
				icon: 'group',
				description: 'Add an organisational container to your workflow',
			});
		});
	});

	describe('TriggerView', () => {
		it('offers the group command', () => {
			const result = TriggerView();
			const groupItem = result.items.at(-1);

			expect(groupItem?.key).toBe(ADD_EMPTY_GROUP_NODE_CREATOR_ITEM);
			expect(groupItem?.type).toBe('command');
		});
<<<<<<< HEAD
=======

		// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
		const setTreatment = (value: boolean) => {
			// @ts-expect-error Getters are writable in the testing pinia
			useTriggerPickerScheduleFirstStore().isTreatment = value;
		};

		it('does not count the exposure when the view is built', () => {
			setTreatment(true);

			TriggerView();

			expect(useTriggerPickerScheduleFirstStore().trackExposed).not.toHaveBeenCalled();
		});

		it('keeps the manual trigger first outside the treatment', () => {
			setTreatment(false);

			const result = TriggerView();

			expect(result.items[0]?.key).toBe(MANUAL_TRIGGER_NODE_TYPE);
		});

		it('puts the schedule first, app triggers second and the manual trigger third in the treatment', () => {
			setTreatment(false);
			const control = TriggerView().items;
			setTreatment(true);

			const result = TriggerView();
			const keys = result.items.map((item) => item.key);
			const firstKeys = [SCHEDULE_TRIGGER_NODE_TYPE, DEFAULT_SUBCATEGORY, MANUAL_TRIGGER_NODE_TYPE];

			expect(keys.slice(0, 3)).toEqual(firstKeys);
			// The other triggers keep the order of the control
			expect(keys.slice(3)).toEqual(
				control.map((item) => item.key).filter((key) => !firstKeys.includes(key)),
			);
			expect(keys.slice(-2)).toEqual([
				OTHER_TRIGGER_NODES_SUBCATEGORY,
				ADD_EMPTY_GROUP_NODE_CREATOR_ITEM,
			]);
			// Only the order changes: no badge or new copy
			expect(result.items).toEqual(expect.arrayContaining(control));
			expect(result.items).toHaveLength(control.length);
		});
		// EOF Experiment cleanup
		it('shows the trigger nodes at the node list icon size', () => {
			const iconSizes = TriggerView().items.flatMap((item) =>
				item.type === 'node' && typeof item.properties.icon === 'string'
					? [[item.key, getNodeIconSize('nodeList', item.properties.icon)]]
					: [],
			);

			expect(iconSizes).toEqual([
				['n8n-nodes-base.manualTrigger', 24],
				['n8n-nodes-base.scheduleTrigger', 24],
				['n8n-nodes-base.webhook', 24],
				['n8n-nodes-base.formTrigger', 24],
				['n8n-nodes-base.executeWorkflowTrigger', 24],
				['@n8n/n8n-nodes-langchain.chatTrigger', 24],
				// No node icon exists for the evaluation trigger yet. The node list keeps its name in line.
				['n8n-nodes-base.evaluationTrigger', 20],
			]);
		});
>>>>>>> 29e0c4cc6 (feat(editor): Add trigger picker schedule first experiment (no-changelog) (#47120))
	});
});
