import { useCanvasNode } from './useCanvasNode';
import { inject, ref } from 'vue';
import type { CanvasNodeData, CanvasNodeInjectionData } from '../canvas.types';
import { CanvasConnectionMode, CanvasNodeRenderType } from '../canvas.types';
import { createPinia, setActivePinia } from 'pinia';
import { EditorEnabledFeaturesKey } from '@/app/constants/injectionKeys';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';

vi.mock('vue', async () => {
	const actual = await vi.importActual('vue');
	return {
		...actual,
		inject: vi.fn(),
	};
});

describe('useCanvasNode', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it('should return default values when node is not provided', () => {
		const result = useCanvasNode();

		expect(result.label.value).toBe('');
		expect(result.connections.value).toEqual({
			[CanvasConnectionMode.Input]: {},
			[CanvasConnectionMode.Output]: {},
		});
		expect(result.isDisabled.value).toBe(false);
		expect(result.isSelected.value).toBeUndefined();
		expect(result.runDataOutputMap.value).toEqual({});
		expect(result.runDataIterations.value).toBe(0);
		expect(result.hasRunData.value).toBe(false);
		expect(result.hasIssues.value).toBe(false);
		expect(result.executionStatus.value).toBeUndefined();
		expect(result.executionWaiting.value).toBeUndefined();
		expect(result.executionRunning.value).toBe(false);
		expect(result.render.value).toEqual({ type: CanvasNodeRenderType.Default, options: {} });
	});

	it('should return node data when node is provided', () => {
		const node = {
			data: ref({
				id: 'node1',
				name: 'Node 1',
				label: 'Node 1',
				subtitle: '',
				type: 'nodeType1',
				typeVersion: 1,
				disabled: true,
				connections: {
					[CanvasConnectionMode.Input]: { '0': [] },
					[CanvasConnectionMode.Output]: {},
				},
				issues: {
					validation: ['validation_error1'],
					visible: true,
				},
				execution: { status: 'running', waiting: 'waiting', running: true },
				runData: { outputMap: {}, iterations: 1, visible: true },
				render: {
					type: CanvasNodeRenderType.Default,
					options: {
						configurable: false,
						configuration: false,
						trigger: false,
					},
				},
			} satisfies CanvasNodeData),
			id: ref('1'),
			label: ref('Node 1'),
			selected: ref(true),
		} satisfies Partial<CanvasNodeInjectionData>;

		vi.mocked(inject).mockReturnValue(node);

		const result = useCanvasNode();

		expect(result.label.value).toBe('Node 1');
		expect(result.name.value).toBe('Node 1');
		expect(result.connections.value).toEqual({
			[CanvasConnectionMode.Input]: { '0': [] },
			[CanvasConnectionMode.Output]: {},
		});
		expect(result.isDisabled.value).toBe(true);
		expect(result.isSelected.value).toBe(true);
		expect(result.runDataOutputMap.value).toEqual({});
		expect(result.runDataIterations.value).toBe(1);
		expect(result.hasRunData.value).toBe(true);
		expect(result.validationErrors.value).toEqual(['validation_error1']);
		expect(result.hasIssues.value).toBe(true);
		expect(result.executionStatus.value).toBe('running');
		expect(result.executionWaiting.value).toBe('waiting');
		expect(result.executionRunning.value).toBe(true);
		expect(result.render.value).toBe(node.data.value.render);
	});

	it('should report a restricted node type with its blocking scope', () => {
		vi.mocked(inject).mockReturnValue({
			data: ref({ type: 'n8n-nodes-base.slack' }),
		} as unknown as CanvasNodeInjectionData);
		const verdict = { name: 'n8n-nodes-base.slack', available: false, scope: 'project' as const };
		vi.spyOn(useTypeAvailabilityPoliciesStore(), 'getNodeTypeAvailability').mockReturnValue(
			verdict,
		);

		const result = useCanvasNode();

		expect(result.isRestricted.value).toBe(true);
		expect(result.restrictionHint.value).toBe(false);
		expect(result.restrictionScope.value).toBe('project');
		expect(result.restriction.value).toEqual(verdict);
	});

	describe('in a past run', () => {
		function mockInject(blockedNodeTypes: string[]) {
			vi.mocked(inject).mockImplementation((key) =>
				key === EditorEnabledFeaturesKey
					? ref({ pastRun: { blockedNodeTypes, blockedCredentialTypes: [] } })
					: { data: ref({ type: 'n8n-nodes-base.slack' }) },
			);
			vi.spyOn(useTypeAvailabilityPoliciesStore(), 'getNodeTypeAvailability').mockReturnValue({
				name: 'n8n-nodes-base.slack',
				available: false,
				scope: 'project',
			});
		}

		it('should report a restriction hint, not a restriction', () => {
			mockInject([]);

			const result = useCanvasNode();

			expect(result.isRestricted.value).toBe(false);
			expect(result.restrictionHint.value).toBe(true);
			expect(result.restrictionScope.value).toBe('project');
		});

		it('should report a restriction when the run was blocked for this node type', () => {
			mockInject(['n8n-nodes-base.slack']);

			const result = useCanvasNode();

			expect(result.isRestricted.value).toBe(true);
			expect(result.restrictionHint.value).toBe(false);
		});
	});
});
