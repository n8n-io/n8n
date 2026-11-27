import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { CommunityNodeType } from '@n8n/api-types';
import type { InstalledPackageWithRestrictions } from '@n8n/rest-api-client/api/communityNodes';
import type { INode, INodeTypeDescription } from 'n8n-workflow';
import { shallowRef } from 'vue';

import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { useCommunityNodesStore } from '../communityNodes.store';
import { useInstallNode } from './useInstallNode';

const { showError, showMessage, track, initializeUnknownNodes, workflowNodes } = vi.hoisted(() => ({
	showError: vi.fn(),
	showMessage: vi.fn(),
	track: vi.fn(),
	initializeUnknownNodes: vi.fn(),
	workflowNodes: { value: [] as INode[] },
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: () => ({ initializeUnknownNodes }),
}));

vi.mock('@/app/stores/workflowDocument.store', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	injectWorkflowDocumentStore: () =>
		shallowRef({
			get allNodes() {
				return workflowNodes.value;
			},
		}),
}));

const PACKAGE = 'n8n-nodes-acme';
const NODE_TYPE = 'n8n-nodes-acme.acme';

const installedPackage = (
	overrides: Partial<InstalledPackageWithRestrictions> = {},
): InstalledPackageWithRestrictions => ({
	packageName: PACKAGE,
	installedVersion: '1.2.0',
	installedNodes: [
		{ name: 'Acme', type: NODE_TYPE, latestVersion: 1 },
		{ name: 'Acme Trigger', type: 'n8n-nodes-acme.acmeTrigger', latestVersion: 1 },
	],
	createdAt: new Date(),
	updatedAt: new Date(),
	...overrides,
});

const node = (name: string, type: string): INode => ({
	id: name,
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

describe('useInstallNode', () => {
	let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
	let communityNodesStore: ReturnType<typeof mockedStore<typeof useCommunityNodesStore>>;
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;
	let policiesStore: ReturnType<typeof mockedStore<typeof useTypeAvailabilityPoliciesStore>>;

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
		workflowNodes.value = [];

		usersStore = mockedStore(useUsersStore);
		settingsStore = mockedStore(useSettingsStore);
		communityNodesStore = mockedStore(useCommunityNodesStore);
		nodeTypesStore = mockedStore(useNodeTypesStore);
		credentialsStore = mockedStore(useCredentialsStore);
		policiesStore = mockedStore(useTypeAvailabilityPoliciesStore);

		usersStore.isAdminOrOwner = true;
		settingsStore.isUnverifiedPackagesEnabled = false;
		communityNodesStore.installPackage.mockResolvedValue(installedPackage());
		nodeTypesStore.getCommunityNodeAttributes.mockResolvedValue({
			npmVersion: '1.2.0',
		} as CommunityNodeType);
		nodeTypesStore.getNodeType = (name: string) =>
			name === NODE_TYPE ? ({ displayName: 'Acme' } as INodeTypeDescription) : null;
	});

	it('rejects a user who is not an owner or admin and installs nothing', async () => {
		usersStore.isAdminOrOwner = false;
		const { installNode, loading } = useInstallNode();

		const result = await installNode({
			type: 'verified',
			packageName: PACKAGE,
			nodeType: NODE_TYPE,
			telemetry: { hasQuickConnect: false, source: 'node creator' },
		});

		expect(result.success).toBe(false);
		expect(result.error?.message).toBe('User is not an owner or admin');
		expect(showError).toHaveBeenCalledWith(result.error, 'Error installing new package');
		expect(communityNodesStore.installPackage).not.toHaveBeenCalled();
		expect(track).not.toHaveBeenCalled();
		expect(loading.value).toBe(false);
	});

	it('installs a verified package at its vetted version, refreshes the stores and updates the canvas', async () => {
		let resolveInstall: (value: InstalledPackageWithRestrictions) => void = () => {};
		communityNodesStore.installPackage.mockReturnValue(
			new Promise((resolve) => {
				resolveInstall = resolve;
			}),
		);
		workflowNodes.value = [
			node('Acme', NODE_TYPE),
			node('Other', 'n8n-nodes-base.set'),
			node('Acme 2', NODE_TYPE),
		];
		const { installNode, loading } = useInstallNode();

		const pending = installNode({
			type: 'verified',
			packageName: PACKAGE,
			nodeType: `${NODE_TYPE}-preview`,
			telemetry: { hasQuickConnect: true, source: 'node creator' },
		});
		await vi.waitFor(() => expect(communityNodesStore.installPackage).toHaveBeenCalled());

		expect(loading.value).toBe(true);
		expect(track).toHaveBeenCalledWith('user started cnr package install', {
			input_string: PACKAGE,
			has_quick_connect: true,
			source: 'node creator',
		});
		expect(communityNodesStore.installPackage).toHaveBeenCalledWith(PACKAGE, '1.2.0');

		resolveInstall(installedPackage());
		const result = await pending;

		expect(result).toEqual({ success: true, restricted: false });
		expect(loading.value).toBe(false);
		expect(nodeTypesStore.getNodeTypes).toHaveBeenCalled();
		expect(nodeTypesStore.fetchCommunityNodePreviews).toHaveBeenCalled();
		expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledWith(true);
		expect(policiesStore.reload).toHaveBeenCalled();
		expect(initializeUnknownNodes).toHaveBeenCalledWith([
			node('Acme', NODE_TYPE),
			node('Acme 2', NODE_TYPE),
		]);
		expect(showMessage).toHaveBeenCalledWith({ title: 'Package installed', type: 'success' });
	});

	it.each([
		{
			case: 'a verified package with no vetted attributes',
			props: { type: 'verified' as const, packageName: PACKAGE, nodeType: NODE_TYPE },
			unverifiedEnabled: false,
			attributes: null,
			expectedArgs: [PACKAGE, undefined],
		},
		{
			case: 'a verified package when unverified packages are enabled',
			props: { type: 'verified' as const, packageName: PACKAGE, nodeType: NODE_TYPE },
			unverifiedEnabled: true,
			attributes: { npmVersion: '1.2.0' },
			expectedArgs: [PACKAGE],
		},
		{
			case: 'an unverified package',
			props: { type: 'unverified' as const, packageName: PACKAGE },
			unverifiedEnabled: false,
			attributes: { npmVersion: '1.2.0' },
			expectedArgs: [PACKAGE],
		},
	])(
		'picks the install version for $case',
		async ({ props, unverifiedEnabled, attributes, expectedArgs }) => {
			settingsStore.isUnverifiedPackagesEnabled = unverifiedEnabled;
			nodeTypesStore.getCommunityNodeAttributes.mockResolvedValue(
				attributes as CommunityNodeType | null,
			);
			const { installNode } = useInstallNode();

			const result = await installNode(props);

			expect(result.success).toBe(true);
			expect(communityNodesStore.installPackage).toHaveBeenCalledWith(...expectedArgs);
			expect(track).not.toHaveBeenCalled();
			expect(initializeUnknownNodes).not.toHaveBeenCalled();
		},
	);

	it('warns about the nodes of the package that a policy restricts', async () => {
		communityNodesStore.installPackage.mockResolvedValue(
			installedPackage({
				policyRestrictions: {
					nodeTypes: [
						{ type: NODE_TYPE, blockedOn: 'instance', optInAvailable: true },
						{ type: 'n8n-nodes-acme.acmeTrigger', blockedOn: 'projects', optInAvailable: false },
					],
				},
			}),
		);
		const { installNode } = useInstallNode();

		const result = await installNode({ type: 'unverified', packageName: PACKAGE });

		expect(result).toEqual({ success: true, restricted: false });
		expect(showMessage).toHaveBeenCalledWith({
			title: 'Package installed',
			type: 'warning',
			message:
				'1 of 2 nodes is restricted on this instance. Projects can allow some of these nodes. 1 node is restricted in some projects.',
		});
	});

	it.each([
		{ scope: 'project' as const, message: 'Acme is restricted in this project.' },
		{ scope: 'instance' as const, message: 'Acme is restricted on this instance.' },
	])(
		'reports a $scope restriction of the selected node instead of the package note',
		async ({ scope, message }) => {
			policiesStore.getNodeTypeAvailability.mockImplementation((name: string) =>
				name === NODE_TYPE ? { name, available: false, scope } : { name, available: true },
			);
			communityNodesStore.installPackage.mockResolvedValue(
				installedPackage({
					policyRestrictions: {
						nodeTypes: [{ type: NODE_TYPE, blockedOn: 'instance', optInAvailable: false }],
					},
				}),
			);
			const { installNode } = useInstallNode();

			const result = await installNode({
				type: 'unverified',
				packageName: PACKAGE,
				selectedNodeType: `${NODE_TYPE}-preview`,
			});

			expect(result).toEqual({ success: true, restricted: true });
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Package installed',
				type: 'warning',
				message,
			});
		},
	);

	it('falls back to the package note when the selected node is not restricted', async () => {
		communityNodesStore.installPackage.mockResolvedValue(
			installedPackage({
				policyRestrictions: {
					nodeTypes: [
						{ type: 'n8n-nodes-acme.acmeTrigger', blockedOn: 'projects', optInAvailable: false },
					],
				},
			}),
		);
		const { installNode } = useInstallNode();

		const result = await installNode({
			type: 'unverified',
			packageName: PACKAGE,
			selectedNodeType: NODE_TYPE,
		});

		expect(result).toEqual({ success: true, restricted: false });
		expect(showMessage).toHaveBeenCalledWith({
			title: 'Package installed',
			type: 'warning',
			message: '1 node is restricted in some projects.',
		});
	});

	it.each([
		{
			case: 'a node API version mismatch',
			error: Object.assign(new Error('incompatible'), {
				httpStatusCode: 400,
				meta: { requiredNodesApiVersion: '2', supportedNodesApiVersion: '1' },
			}),
			title: 'Package not compatible with this n8n version',
		},
		{
			case: 'any other failure',
			error: Object.assign(new Error('network down'), { httpStatusCode: 500 }),
			title: 'Error installing new package',
		},
	])('shows an error and clears loading on $case', async ({ error, title }) => {
		communityNodesStore.installPackage.mockRejectedValue(error);
		const { installNode, loading } = useInstallNode();

		const result = await installNode({ type: 'unverified', packageName: PACKAGE });

		expect(result).toEqual({ success: false, error });
		expect(showError).toHaveBeenCalledWith(error, title);
		expect(showMessage).not.toHaveBeenCalled();
		expect(loading.value).toBe(false);
	});
});
