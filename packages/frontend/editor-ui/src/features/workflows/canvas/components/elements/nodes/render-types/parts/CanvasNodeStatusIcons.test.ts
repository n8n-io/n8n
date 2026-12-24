import {
	createCanvasNodeProvide,
	createCanvasProvide,
} from '@/features/workflows/canvas/__tests__/utils';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, type MockedStore } from '@/__tests__/utils';
import {
	EditorEnabledFeaturesKey,
	WorkflowDocumentStoreKey,
	type EditorEnabledFeatures,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createTestNode } from '@/__tests__/mocks';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { createTestProject } from '@/features/collaboration/projects/__tests__/utils';
import {
	CanvasNodeDirtiness,
	CanvasNodeRenderType,
	type CanvasNodeData,
} from '../../../../../canvas.types';
import { createTestingPinia } from '@pinia/testing';
import { getActivePinia, setActivePinia } from 'pinia';
import { computed, type ComputedRef } from 'vue';
import type { IPinData } from 'n8n-workflow';
import type { Scope } from '@n8n/permissions';
import type * as actualVueRouter from 'vue-router';
import { type RouteLocationNormalizedLoadedGeneric, useRoute } from 'vue-router';
import CanvasNodeStatusIcons from './CanvasNodeStatusIcons.vue';
import userEvent from '@testing-library/user-event';
import { screen, within } from '@testing-library/vue';

vi.mock('vue-router', async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...(actual as typeof actualVueRouter),
		useRoute: vi.fn(),
	};
});

const versionPickerFlag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/features/ndv/settings/composables/useNodeVersionPickerFlag', async () => {
	const { computed } = await import('vue');
	return { useNodeVersionPickerFlag: () => computed(() => versionPickerFlag.enabled) };
});

const foreignCredentials = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('@/app/composables/useNodeHelpers', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/app/composables/useNodeHelpers')>();
	return {
		...actual,
		useNodeHelpers: (...args: Parameters<typeof actual.useNodeHelpers>) => ({
			...actual.useNodeHelpers(...args),
			getForeignCredentialsIfSharingEnabled: () => foreignCredentials.ids,
		}),
	};
});

const pinnedDataByNodeName: IPinData = {};
const executionPinDataByNodeId = new Map<string, ComputedRef<IPinData[string] | undefined>>();
const executionIssuesByNodeId = new Map<string, ComputedRef<string[]>>();

vi.mock('@/features/workflows/canvas/canvas.utils', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/features/workflows/canvas/canvas.utils')>();
	return {
		...actual,
		injectCanvasRenderData: vi.fn(() => ({
			value: actual.createEmptyCanvasRenderData({
				pinnedDataByNodeName,
				getDisplayedExecutionPinData: (nodeId: string) =>
					executionPinDataByNodeId.get(nodeId)?.value,
				executionIssuesByNodeId,
			}),
		})),
	};
});

const pastRunProvide = (
	blockedNodeTypes: string[] = [],
	blockedCredentialTypes: string[] = [],
) => ({
	[EditorEnabledFeaturesKey as symbol]: computed(() => ({
		pastRun: { blockedNodeTypes, blockedCredentialTypes },
	})),
});

const renderComponent = createComponentRenderer(CanvasNodeStatusIcons, {
	pinia: createTestingPinia(),
});

const mockedUseRoute = vi.mocked(useRoute);

// A tooltip also renders a visually hidden copy of its text for screen readers.
async function expectTooltipLine(text: string) {
	expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
}

describe('CanvasNodeStatusIcons', () => {
	let nodeTypesStore: MockedStore<typeof useNodeTypesStore>;
	let typeAvailabilityPoliciesStore: MockedStore<typeof useTypeAvailabilityPoliciesStore>;

	beforeEach(() => {
		nodeTypesStore = mockedStore(useNodeTypesStore);
		typeAvailabilityPoliciesStore = mockedStore(useTypeAvailabilityPoliciesStore);
		mockedUseRoute.mockReturnValue({} as RouteLocationNormalizedLoadedGeneric);
		for (const key of Object.keys(pinnedDataByNodeName)) {
			delete pinnedDataByNodeName[key];
		}
		executionPinDataByNodeId.clear();
		executionIssuesByNodeId.clear();
	});

	it.each([
		{ setupRequired: true, executionError: false, pending: true },
		{ setupRequired: false, executionError: false, pending: false },
		{ setupRequired: true, executionError: true, pending: false },
	])(
		'distinguishes missing credentials from errors: %j',
		({ setupRequired, executionError, pending }) => {
			if (executionError)
				executionIssuesByNodeId.set(
					'node',
					computed(() => ['Request failed']),
				);
			const { getByTestId, queryByTestId } = renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({
							id: 'node',
							data: {
								issues: { visible: true, validation: ['Select a credential'], setupRequired },
							},
						}),
					},
				},
			});
			expect(getByTestId(pending ? 'node-setup-required' : 'node-issues')).toBeVisible();
			expect(queryByTestId(pending ? 'node-issues' : 'node-setup-required')).toBeNull();
		},
	);

	describe('showNodeIssues host flag', () => {
		const validationIssues = { visible: true, validation: ['Parameter "Project" is required.'] };

		const renderWithFeatures = (
			features: EditorEnabledFeatures | undefined,
			data: Partial<CanvasNodeData> = {},
		) =>
			renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({ data }),
						...(features ? { [EditorEnabledFeaturesKey]: computed(() => features) } : {}),
					},
				},
			});

		it.each([
			{ label: 'no host features', features: undefined },
			{ label: 'the flag omitted', features: {} },
			{ label: 'the flag set to true', features: { showNodeIssues: true } },
		])('should render validation issues with $label', ({ features }) => {
			const { getByTestId } = renderWithFeatures(features, { issues: validationIssues });

			expect(getByTestId('node-issues')).toBeInTheDocument();
		});

		it('should hide validation issues when the host sets the flag to false', () => {
			const { queryByTestId } = renderWithFeatures(
				{ showNodeIssues: false },
				{ issues: validationIssues },
			);

			expect(queryByTestId('node-issues')).not.toBeInTheDocument();
		});

		it('should hide execution errors when the host sets the flag to false', () => {
			executionIssuesByNodeId.set(
				'node',
				computed(() => ['Request failed']),
			);

			const { queryByTestId } = renderWithFeatures({ showNodeIssues: false });

			expect(queryByTestId('node-issues')).not.toBeInTheDocument();
		});

		it('should hide the credential setup warning when the host sets the flag to false', () => {
			const document = useWorkflowDocumentStore(createWorkflowDocumentId('workflow'));
			vi.spyOn(document, 'getNodeById').mockReturnValue({
				...createTestNode({ id: 'node', credentials: {} }),
				issues: { credentials: { slackApi: ['Select a credential'] } },
			});

			const { queryByTestId } = renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({
							data: { issues: { visible: true, validation: ['Select a credential'] } },
						}),
						[WorkflowDocumentStoreKey]: computed(() => document),
						[EditorEnabledFeaturesKey]: computed(() => ({
							credentialSetupWarnings: true,
							showNodeIssues: false,
						})),
					},
				},
			});

			expect(queryByTestId('node-setup-required')).not.toBeInTheDocument();
			expect(queryByTestId('node-issues')).not.toBeInTheDocument();
		});

		it('should keep the deprecated icon when the host sets the flag to false', () => {
			const { getByTestId, queryByTestId } = renderWithFeatures(
				{ showNodeIssues: false },
				{
					issues: validationIssues,
					render: { type: CanvasNodeRenderType.Default, options: { deprecated: true } },
				},
			);

			expect(getByTestId('canvas-node-status-deprecated')).toBeInTheDocument();
			expect(queryByTestId('node-issues')).not.toBeInTheDocument();
		});
	});

	it('should render correctly for a pinned node', () => {
		pinnedDataByNodeName['Test Node'] = [{ json: { key: 'value' } }];

		const { getByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide(),
				},
			},
		});

		expect(getByTestId('canvas-node-status-pinned')).toBeInTheDocument();
	});

	it('should not render pinned icon when disabled', () => {
		pinnedDataByNodeName['Test Node'] = [{ json: { key: 'value' } }];

		const { queryByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({
						data: { disabled: true },
					}),
				},
			},
		});

		expect(queryByTestId('canvas-node-status-pinned')).not.toBeInTheDocument();
	});

	it('should render the pinned icon for a node with execution pin data', () => {
		executionPinDataByNodeId.set(
			'node',
			computed(() => [{ json: { key: 'value' } }]),
		);

		const { getByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({
						data: {
							execution: { status: 'success', running: false },
							runData: { outputMap: {}, iterations: 1, visible: true },
						},
					}),
				},
			},
		});

		expect(getByTestId('canvas-node-status-pinned')).toBeInTheDocument();
	});

	it('should render the pinned icon for workflow pin data without execution pin data', () => {
		pinnedDataByNodeName['Test Node'] = [{ json: { key: 'value' } }];

		const { getByTestId, queryByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({
						data: {
							execution: { status: 'success', running: false },
							runData: { outputMap: {}, iterations: 1, visible: true },
						},
					}),
				},
			},
		});

		expect(getByTestId('canvas-node-status-pinned')).toBeInTheDocument();
		expect(queryByTestId('canvas-node-status-success')).not.toBeInTheDocument();
	});

	it('should use the pinned icon when both workflow and execution pin data are present', () => {
		executionPinDataByNodeId.set(
			'node',
			computed(() => [{ json: { source: 'execution' } }]),
		);
		pinnedDataByNodeName['Test Node'] = [{ json: { key: 'value' } }];

		const { getByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide(),
				},
			},
		});

		expect(getByTestId('canvas-node-status-pinned')).toBeInTheDocument();
	});

	it('should keep validation issues ahead of execution pin data', () => {
		executionPinDataByNodeId.set(
			'node',
			computed(() => [{ json: { key: 'value' } }]),
		);

		const { getByTestId, queryByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({
						data: {
							issues: {
								validation: ['Parameter "Project" is required.'],
								visible: true,
							},
						},
					}),
				},
			},
		});

		expect(getByTestId('node-issues')).toBeInTheDocument();
		expect(queryByTestId('canvas-node-status-pinned')).not.toBeInTheDocument();
	});

	it('should render correctly for a node that ran successfully', () => {
		const { getByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({
						data: {
							execution: { status: 'success', running: false },
							runData: { outputMap: {}, iterations: 15, visible: true },
						},
					}),
				},
			},
		});

		expect(getByTestId('canvas-node-status-success')).toHaveTextContent('15');
	});

	it('should not render success icon for a node that was canceled', () => {
		const { queryByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({
						data: {
							execution: { status: 'canceled', running: false },
							runData: { outputMap: {}, iterations: 15, visible: true },
						},
					}),
				},
			},
		});

		expect(queryByTestId('canvas-node-status-success')).not.toBeInTheDocument();
	});

	describe('deprecated node', () => {
		const renderDeprecated = () =>
			renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({
							data: {
								issues: { visible: true, validation: ['Parameter "Code" is required.'] },
								render: { type: CanvasNodeRenderType.Default, options: { deprecated: true } },
							},
						}),
					},
				},
			});

		it('should render the deprecated icon ahead of validation issues', () => {
			const { getByTestId, queryByTestId } = renderDeprecated();

			expect(getByTestId('canvas-node-status-deprecated')).toBeInTheDocument();
			expect(queryByTestId('node-issues')).not.toBeInTheDocument();
		});

		describe('on a version that can move to a supported one', () => {
			const renderOnDeprecatedVersion = () =>
				renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({
								data: {
									type: 'n8n-nodes-base.httpRequest',
									typeVersion: 1,
									render: {
										type: CanvasNodeRenderType.Default,
										options: { deprecated: true, deprecatedReplacementName: 'Code' },
									},
								},
							}),
						},
					},
				});

			beforeEach(() => {
				nodeTypesStore.getNodeVersions = vi.fn().mockReturnValue([1, 2]);
				nodeTypesStore.getNodeType = vi.fn().mockReturnValue(null);
				nodeTypesStore.isNodeDeprecated = vi.fn(
					({ typeVersion }: { typeVersion: number }) => typeVersion === 1,
				);
			});

			afterEach(() => {
				versionPickerFlag.enabled = false;
				foreignCredentials.ids = [];
			});

			it('points to the Settings tab when the version picker is on', async () => {
				versionPickerFlag.enabled = true;
				const { getByTestId } = renderOnDeprecatedVersion();

				await userEvent.hover(getByTestId('canvas-node-status-deprecated').firstElementChild!);

				await expectTooltipLine(
					'This version is deprecated and can no longer be edited. Move the node to a supported version in the Settings tab.',
				);
			});

			it('keeps the replacement text when a credential the user cannot use blocks edits', async () => {
				versionPickerFlag.enabled = true;
				foreignCredentials.ids = ['cred-1'];
				const { getByTestId } = renderOnDeprecatedVersion();

				await userEvent.hover(getByTestId('canvas-node-status-deprecated').firstElementChild!);

				await expectTooltipLine(
					'This node is deprecated and can no longer be edited. Replace it with the Code node.',
				);
			});

			it('keeps the replacement text when the version picker is off', async () => {
				const { getByTestId } = renderOnDeprecatedVersion();

				await userEvent.hover(getByTestId('canvas-node-status-deprecated').firstElementChild!);

				await expectTooltipLine(
					'This node is deprecated and can no longer be edited. Replace it with the Code node.',
				);
			});
		});

		it('should render execution errors ahead of the deprecated icon', () => {
			executionIssuesByNodeId.set(
				'node',
				computed(() => ['Request failed']),
			);

			const { getByTestId, queryByTestId } = renderDeprecated();

			expect(getByTestId('node-issues')).toBeInTheDocument();
			expect(queryByTestId('canvas-node-status-deprecated')).not.toBeInTheDocument();
		});
	});

	it('should render correctly for a dirty node that has run successfully', () => {
		const { getByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({
						data: {
							runData: { outputMap: {}, iterations: 15, visible: true },
							render: {
								type: CanvasNodeRenderType.Default,
								options: { dirtiness: CanvasNodeDirtiness.PARAMETERS_UPDATED },
							},
						},
					}),
				},
			},
		});

		expect(getByTestId('canvas-node-status-warning')).toBeInTheDocument();
	});

	it('should render warning icon when node is not installed', () => {
		nodeTypesStore.getIsNodeInstalled = vi.fn().mockReturnValue(false);
		const { queryByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({ data: { type: 'n8n-nodes-test.testNode' } }),
				},
			},
		});

		expect(queryByTestId('node-not-installed')).toBeInTheDocument();
	});
	it('should not render warning icon when node is not installed and route is demo', () => {
		mockedUseRoute.mockReturnValue({
			name: VIEWS.DEMO,
		} as RouteLocationNormalizedLoadedGeneric);
		nodeTypesStore.getIsNodeInstalled = vi.fn().mockReturnValue(false);
		const { queryByTestId } = renderComponent({
			global: {
				provide: {
					...createCanvasProvide(),
					...createCanvasNodeProvide({ data: { type: 'n8n-nodes-test.testNode' } }),
				},
			},
		});

		expect(queryByTestId('node-not-installed')).not.toBeInTheDocument();
	});

	describe('restricted node type', () => {
		beforeEach(() => {
			restrict({ scope: 'instance' });
			typeAvailabilityPoliciesStore.policyProject = null;
		});

		function restrict({
			scope,
			optInAvailable = false,
		}: {
			scope: 'instance' | 'project';
			optInAvailable?: boolean;
		}) {
			typeAvailabilityPoliciesStore.getNodeTypeAvailability.mockReturnValue({
				name: 'n8n-nodes-base.slack',
				available: false,
				scope,
				optInAvailable,
			});
		}

		function renderSlackNode({ readOnly = false }: { readOnly?: boolean } = {}) {
			return renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({ readOnly, data: { type: 'n8n-nodes-base.slack' } }),
					},
				},
			});
		}

		async function hoverLock(options: { readOnly?: boolean } = {}) {
			const { getByTestId } = renderSlackNode(options);
			await userEvent.hover(getByTestId('node-restricted').firstElementChild!);
		}

		it('should render the lock badge for a restricted node type', () => {
			const { queryByTestId } = renderSlackNode();

			expect(queryByTestId('node-restricted')).toBeInTheDocument();
		});

		describe('in a past run', () => {
			const successData: Partial<CanvasNodeData> = {
				type: 'n8n-nodes-base.slack',
				execution: { status: 'success', running: false },
				runData: { outputMap: {}, iterations: 2, visible: true },
			};

			it('should show the success mark and the hint lock', () => {
				const { getByTestId, queryByTestId } = renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({ data: successData }),
							...pastRunProvide(),
						},
					},
				});

				const success = getByTestId('canvas-node-status-success');
				expect(success).toHaveTextContent('2');
				expect(within(success).getByTestId('node-restriction-hint')).toBeInTheDocument();
				expect(queryByTestId('node-restricted')).not.toBeInTheDocument();
			});

			it('should show the hint lock alone for a node that did not run', () => {
				const { getByTestId, queryByTestId } = renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({
								data: {
									type: 'n8n-nodes-base.slack',
									execution: { status: 'new', running: false },
								},
							}),
							...pastRunProvide(),
						},
					},
				});

				expect(getByTestId('node-restriction-hint')).toBeInTheDocument();
				expect(queryByTestId('canvas-node-status-success')).not.toBeInTheDocument();
			});

			it('should show the error mark and the hint lock for an execution error', () => {
				executionIssuesByNodeId.set(
					'node',
					computed(() => ['Request failed']),
				);

				const { getByTestId } = renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({ data: successData }),
							...pastRunProvide(),
						},
					},
				});

				expect(
					within(getByTestId('node-issues')).getByTestId('node-restriction-hint'),
				).toBeInTheDocument();
			});

			it('should show the warning mark and the hint lock', () => {
				const { getByTestId } = renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({
								data: {
									...successData,
									render: {
										type: CanvasNodeRenderType.Default,
										options: { dirtiness: CanvasNodeDirtiness.PARAMETERS_UPDATED },
									},
								},
							}),
							...pastRunProvide(),
						},
					},
				});

				expect(getByTestId('canvas-node-status-warning')).toBeInTheDocument();
				expect(getByTestId('node-restriction-hint')).toBeInTheDocument();
			});

			it.each<{ state: string; data: Partial<CanvasNodeData>; pinned?: boolean; testId?: string }>([
				{
					state: 'pinned data',
					data: successData,
					pinned: true,
					testId: 'canvas-node-status-pinned',
				},
				{
					state: 'validation issues',
					data: { ...successData, issues: { visible: true, validation: ['Channel is required.'] } },
					testId: 'node-issues',
				},
				{
					state: 'a deprecated type',
					data: {
						...successData,
						render: { type: CanvasNodeRenderType.Default, options: { deprecated: true } },
					},
					testId: 'canvas-node-status-deprecated',
				},
				{ state: 'a deactivated state', data: { ...successData, disabled: true } },
				{
					state: 'an unknown status',
					data: { type: 'n8n-nodes-base.slack', execution: { status: 'unknown', running: false } },
				},
			])('should show the hint lock next to $state', ({ data, pinned, testId }) => {
				if (pinned) pinnedDataByNodeName['Test Node'] = [{ json: { key: 'value' } }];

				const { getByTestId, queryByTestId } = renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({ data }),
							...pastRunProvide(),
						},
					},
				});

				const container = testId ? within(getByTestId(testId)) : { getByTestId };
				expect(container.getByTestId('node-restriction-hint')).toBeInTheDocument();
				expect(queryByTestId('node-restricted')).not.toBeInTheDocument();
			});

			it('should name the policy and the scope in the hint tooltip', async () => {
				const { getByTestId } = renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({ data: successData }),
							...pastRunProvide(),
						},
					},
				});

				await userEvent.hover(getByTestId('node-restriction-hint'));

				// The tooltip also renders a visually hidden copy for screen readers.
				expect(
					(await screen.findAllByText('This node type is restricted on this instance.')).length,
				).toBeGreaterThan(0);
				expect(
					(await screen.findAllByText(/^Restricted by the current policy\./)).length,
				).toBeGreaterThan(0);
			});

			it('should show the full lock when the run was blocked for this node type', () => {
				const { getByTestId, queryByTestId } = renderComponent({
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({ data: successData }),
							...pastRunProvide(['n8n-nodes-base.slack']),
						},
					},
				});

				expect(getByTestId('node-restricted')).toBeInTheDocument();
				expect(queryByTestId('node-restriction-hint')).not.toBeInTheDocument();
			});
		});

		it('should show no hint lock in the editor', () => {
			const { getByTestId, queryByTestId } = renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({
							data: {
								type: 'n8n-nodes-base.slack',
								execution: { status: 'success', running: false },
								runData: { outputMap: {}, iterations: 2, visible: true },
							},
						}),
					},
				},
			});

			expect(getByTestId('node-restricted')).toBeInTheDocument();
			expect(queryByTestId('node-restriction-hint')).not.toBeInTheDocument();
		});

		it('should keep the lock badge ahead of the not-installed badge', () => {
			nodeTypesStore.getIsNodeInstalled = vi.fn().mockReturnValue(false);
			const { queryByTestId } = renderSlackNode();

			expect(queryByTestId('node-restricted')).toBeInTheDocument();
			expect(queryByTestId('node-not-installed')).not.toBeInTheDocument();
		});

		it('should name the instance scope and the next step in the tooltip', async () => {
			await hoverLock();

			await expectTooltipLine('Restricted on this instance');
			await expectTooltipLine('Contact an instance admin or replace the node to continue.');
		});

		it.each([
			{
				scope: 'project' as const,
				optInAvailable: false,
				readOnly: false,
				title: 'Restricted in this project',
				nextStep: 'Contact a project admin or replace the node to continue.',
			},
			{
				scope: 'instance' as const,
				optInAvailable: true,
				readOnly: false,
				title: 'Restricted on this instance',
				nextStep:
					'A project admin can allow it for this project. Contact one or replace the node to continue.',
			},
			{
				scope: 'instance' as const,
				optInAvailable: false,
				readOnly: true,
				title: 'Restricted on this instance',
				nextStep: 'Contact an instance admin to continue.',
			},
			{
				scope: 'project' as const,
				optInAvailable: false,
				readOnly: true,
				title: 'Restricted in this project',
				nextStep: 'Contact a project admin to continue.',
			},
			{
				scope: 'instance' as const,
				optInAvailable: true,
				readOnly: true,
				title: 'Restricted on this instance',
				nextStep: 'A project admin can allow it for this project. Contact one to continue.',
			},
		])(
			'should name the next step for a node in a team project: %j',
			async ({ scope, optInAvailable, readOnly, title, nextStep }) => {
				restrict({ scope, optInAvailable });
				typeAvailabilityPoliciesStore.policyProject = createTestProject({ id: 'project-1' });

				await hoverLock({ readOnly });

				await expectTooltipLine(title);
				await expectTooltipLine(nextStep);
				if (readOnly) {
					expect(screen.queryByText(/replace the node/)).not.toBeInTheDocument();
				}
			},
		);

		it('should not render the lock badge for an allowed node type', () => {
			typeAvailabilityPoliciesStore.getNodeTypeAvailability.mockReturnValue({
				name: 'n8n-nodes-base.slack',
				available: true,
			});
			const { queryByTestId } = renderSlackNode();

			expect(queryByTestId('node-restricted')).not.toBeInTheDocument();
		});
	});

	describe('node with a restricted credential type', () => {
		let credentialsStore: MockedStore<typeof useCredentialsStore>;

		beforeEach(() => {
			typeAvailabilityPoliciesStore.getNodeTypeAvailability.mockImplementation((name) => ({
				name,
				available: true,
			}));
			typeAvailabilityPoliciesStore.getCredentialTypeAvailability.mockImplementation((type) =>
				type === 'slackApi'
					? { name: 'slackApi', available: false, scope: 'instance' }
					: { name: type, available: true },
			);
			credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialTypeByName = vi
				.fn()
				.mockImplementation((type: string) =>
					type === 'slackApi' ? { name: 'slackApi', displayName: 'Slack API' } : undefined,
				);
			credentialsStore.getCredentialById = vi.fn().mockReturnValue(undefined);
			credentialsStore.getUsableCredentialById = vi.fn().mockReturnValue(undefined);
		});

		function renderSlackNode({
			credentialType = 'slackApi',
			disabled = false,
			provide = {},
			data = {},
		}: {
			credentialType?: string;
			disabled?: boolean;
			provide?: Record<symbol, unknown>;
			data?: Partial<CanvasNodeData>;
		} = {}) {
			const canvasPinia = getActivePinia();
			setActivePinia(createTestingPinia({ stubActions: false }));
			const document = useWorkflowDocumentStore(createWorkflowDocumentId('workflow'));
			setActivePinia(canvasPinia);
			vi.spyOn(document, 'getNodeById').mockReturnValue(
				createTestNode({
					id: 'node',
					type: 'n8n-nodes-base.slack',
					credentials: { [credentialType]: { id: '1', name: 'Slack account' } },
				}),
			);

			return renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({
							id: 'node',
							data: { type: 'n8n-nodes-base.slack', disabled, ...data },
						}),
						[WorkflowDocumentStoreKey]: computed(() => document),
						...provide,
					},
				},
			});
		}

		it('should render the warning badge when the node uses a restricted credential type', () => {
			const { queryByTestId } = renderSlackNode();

			expect(queryByTestId('node-credential-type-restricted')).toBeInTheDocument();
		});

		it('should name the credential type and the scope in the tooltip', async () => {
			const { getByTestId } = renderSlackNode();

			await userEvent.hover(getByTestId('node-credential-type-restricted').firstElementChild!);

			await expectTooltipLine(
				"Slack API credentials are restricted on this instance. Workflows can't use them.",
			);
		});

		it('should render nothing for an allowed credential type', () => {
			const { queryByTestId } = renderSlackNode({ credentialType: 'slackOAuth2Api' });

			expect(queryByTestId('node-credential-type-restricted')).not.toBeInTheDocument();
		});

		it('should judge the selected credential by its own type', () => {
			credentialsStore.getCredentialById = vi
				.fn()
				.mockReturnValue({ id: '1', name: 'Slack account', type: 'slackApi' });

			const { queryByTestId } = renderSlackNode({ credentialType: 'slackOAuth2Api' });

			expect(queryByTestId('node-credential-type-restricted')).toBeInTheDocument();
		});

		it('should find the selected credential in the usable credentials of the workflow', () => {
			credentialsStore.getUsableCredentialById = vi
				.fn()
				.mockReturnValue({ id: '1', name: 'Slack account', type: 'slackApi' });

			const { queryByTestId } = renderSlackNode({ credentialType: 'slackOAuth2Api' });

			expect(credentialsStore.getCredentialById).not.toHaveBeenCalled();
			expect(queryByTestId('node-credential-type-restricted')).toBeInTheDocument();
		});

		it('should show the disabled icon on a disabled node', () => {
			const { queryByTestId } = renderSlackNode({ disabled: true });

			expect(queryByTestId('node-credential-type-restricted')).not.toBeInTheDocument();
		});

		it('should render the badge as soon as a restricted credential is selected', async () => {
			// One pinia with real actions, so the document store updates its nodes as the editor does.
			const canvasPinia = getActivePinia();
			const pinia = createTestingPinia({ stubActions: false });
			setActivePinia(pinia);
			try {
				const policies = useTypeAvailabilityPoliciesStore();
				vi.spyOn(policies, 'getNodeTypeAvailability').mockImplementation((name) => ({
					name,
					available: true,
				}));
				vi.spyOn(policies, 'getCredentialTypeAvailability').mockImplementation((name) =>
					name === 'slackApi'
						? { name, available: false, scope: 'instance' }
						: { name, available: true },
				);

				const document = useWorkflowDocumentStore(createWorkflowDocumentId('live'));
				document.setNodes([
					createTestNode({ id: 'node', name: 'Slack', type: 'n8n-nodes-base.slack' }),
				]);

				const { queryByTestId, findByTestId } = renderComponent({
					pinia,
					global: {
						provide: {
							...createCanvasProvide(),
							...createCanvasNodeProvide({ id: 'node', data: { type: 'n8n-nodes-base.slack' } }),
							[WorkflowDocumentStoreKey]: computed(() => document),
						},
					},
				});
				expect(queryByTestId('node-credential-type-restricted')).not.toBeInTheDocument();

				document.updateNodeProperties({
					name: 'Slack',
					properties: { credentials: { slackApi: { id: '1', name: 'Slack account' } } },
				});

				expect(await findByTestId('node-credential-type-restricted')).toBeInTheDocument();
			} finally {
				setActivePinia(canvasPinia);
			}
		});

		it('should move a restricted credential type into the hint in a past run', () => {
			const { getByTestId, queryByTestId } = renderSlackNode({
				provide: pastRunProvide(),
				data: {
					execution: { status: 'success', running: false },
					runData: { outputMap: {}, iterations: 1, visible: true },
				},
			});

			expect(queryByTestId('node-credential-type-restricted')).not.toBeInTheDocument();
			expect(
				within(getByTestId('canvas-node-status-success')).getByTestId('node-restriction-hint'),
			).toBeInTheDocument();
		});

		it('should keep the warning badge in a past run that was blocked for this credential type', () => {
			const { getByTestId, queryByTestId } = renderSlackNode({
				provide: pastRunProvide([], ['slackApi']),
			});

			expect(getByTestId('node-credential-type-restricted')).toBeInTheDocument();
			expect(queryByTestId('node-restriction-hint')).not.toBeInTheDocument();
		});

		it('should show the badge and the node type hint when the block names only the credential type', () => {
			typeAvailabilityPoliciesStore.getNodeTypeAvailability.mockReturnValue({
				name: 'n8n-nodes-base.slack',
				available: false,
				scope: 'instance',
			});

			const { getByTestId } = renderSlackNode({ provide: pastRunProvide([], ['slackApi']) });

			expect(
				within(getByTestId('node-credential-type-restricted')).getByTestId('node-restriction-hint'),
			).toBeInTheDocument();
		});

		it('should keep the node type lock ahead of it', () => {
			typeAvailabilityPoliciesStore.getNodeTypeAvailability.mockReturnValue({
				name: 'n8n-nodes-base.slack',
				available: false,
				scope: 'instance',
			});

			const { queryByTestId } = renderSlackNode();

			expect(queryByTestId('node-restricted')).toBeInTheDocument();
			expect(queryByTestId('node-credential-type-restricted')).not.toBeInTheDocument();
		});
	});

	describe('sub-workflow with a restricted node type', () => {
		beforeEach(() => {
			typeAvailabilityPoliciesStore.getNodeTypeAvailability.mockReturnValue({
				name: 'n8n-nodes-base.executeWorkflow',
				available: true,
			});
		});

		function renderExecuteWorkflowNode(scopes: Scope[]) {
			// The testing pinia stubs actions, so the document gets a pinia of its own to set scopes.
			const canvasPinia = getActivePinia();
			setActivePinia(createTestingPinia({ stubActions: false }));
			const document = useWorkflowDocumentStore(createWorkflowDocumentId('parent'));
			document.setScopes(scopes);
			setActivePinia(canvasPinia);
			vi.spyOn(document, 'getNodeById').mockReturnValue(
				createTestNode({
					id: 'node',
					type: 'n8n-nodes-base.executeWorkflow',
					parameters: { workflowId: { __rl: true, mode: 'list', value: 'child' } },
				}),
			);
			typeAvailabilityPoliciesStore.getSubWorkflowCheck.mockReturnValue({
				draft: [
					{
						kind: 'node-type-unavailable',
						checkId: 'node-type-availability',
						message: 'blocked',
						subject: 'n8n-nodes-base.set',
						subjectType: 'nodeType',
						scope: 'project',
					},
				],
				published: null,
			});

			return renderComponent({
				global: {
					provide: {
						...createCanvasProvide(),
						...createCanvasNodeProvide({
							id: 'node',
							data: { type: 'n8n-nodes-base.executeWorkflow' },
						}),
						[WorkflowDocumentStoreKey]: computed(() => document),
					},
				},
			});
		}

		it('should render the warning badge for a builder of the parent', () => {
			const { queryByTestId } = renderExecuteWorkflowNode(['workflow:update']);

			expect(typeAvailabilityPoliciesStore.fetchSubWorkflowCheck).toHaveBeenCalledWith(
				'parent',
				'child',
				{ force: false },
			);
			expect(queryByTestId('node-sub-workflow-restricted')).toBeInTheDocument();
		});

		it('should name the blocked node types and the scope in the tooltip', async () => {
			const { getByTestId } = renderExecuteWorkflowNode(['workflow:update']);

			await userEvent.hover(getByTestId('node-sub-workflow-restricted').firstElementChild!);

			expect(
				await screen.findByText("Restricted in the sub-workflow's project: 'n8n-nodes-base.set'.", {
					exact: false,
				}),
			).toBeInTheDocument();
		});

		it('should not check for a user who cannot update the parent', () => {
			const { queryByTestId } = renderExecuteWorkflowNode(['workflow:read']);

			expect(typeAvailabilityPoliciesStore.fetchSubWorkflowCheck).not.toHaveBeenCalled();
			expect(queryByTestId('node-sub-workflow-restricted')).not.toBeInTheDocument();
		});
	});
});
