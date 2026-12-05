import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { shallowRef } from 'vue';
import type { InstalledPackageWithRestrictions } from '@n8n/rest-api-client/api/communityNodes';
import { i18n } from '@n8n/i18n';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';

import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { getNodeItemRestriction } from '@/features/shared/nodeCreator/nodeCreator.utils';
import { useCommunityNodesStore } from '../communityNodes.store';
import { useInstallNode } from './useInstallNode';

const showError = vi.fn();
const showMessage = vi.fn();
const track = vi.fn();
const initializeUnknownNodes = vi.fn();
const workflowDocument = shallowRef({ allNodes: [] as Array<{ name: string; type: string }> });

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: () => ({ initializeUnknownNodes }),
}));

vi.mock('@/app/stores/workflowDocument.store', () => ({
	injectWorkflowDocumentStore: () => workflowDocument,
}));

vi.mock('@/features/shared/nodeCreator/nodeCreator.utils', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/features/shared/nodeCreator/nodeCreator.utils')>()),
	getNodeItemRestriction: vi.fn(),
}));

const PACKAGE_NAME = 'n8n-nodes-example';
const NODE_TYPE = 'n8n-nodes-example.example';

const installedPackage = (
	overrides: Partial<InstalledPackageWithRestrictions> = {},
): InstalledPackageWithRestrictions => ({
	packageName: PACKAGE_NAME,
	installedVersion: '1.0.0',
	installedNodes: [{ name: 'Example', type: NODE_TYPE, latestVersion: 1 }],
	createdAt: new Date(),
	updatedAt: new Date(),
	...overrides,
});

describe('useInstallNode', () => {
	let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
	let communityNodesStore: ReturnType<typeof mockedStore<typeof useCommunityNodesStore>>;
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;
	let policiesStore: ReturnType<typeof mockedStore<typeof useTypeAvailabilityPoliciesStore>>;

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia());
		workflowDocument.value = { allNodes: [] };

		usersStore = mockedStore(useUsersStore);
		settingsStore = mockedStore(useSettingsStore);
		communityNodesStore = mockedStore(useCommunityNodesStore);
		nodeTypesStore = mockedStore(useNodeTypesStore);
		credentialsStore = mockedStore(useCredentialsStore);
		policiesStore = mockedStore(useTypeAvailabilityPoliciesStore);

		usersStore.isAdminOrOwner = true;
		settingsStore.isUnverifiedPackagesEnabled = false;
		communityNodesStore.installPackage.mockResolvedValue(installedPackage());
		vi.mocked(getNodeItemRestriction).mockReturnValue(undefined);
	});

	it('rejects users who are not an owner or admin and installs nothing', async () => {
		usersStore.isAdminOrOwner = false;
		const { installNode } = useInstallNode();

		const result = await installNode({
			type: 'unverified',
			packageName: PACKAGE_NAME,
			telemetry: { hasQuickConnect: false, source: 'nodes panel' },
		});

		expect(result.success).toBe(false);
		expect(result.error?.message).toBe('User is not an owner or admin');
		expect(showError).toHaveBeenCalledWith(
			result.error,
			i18n.baseText('settings.communityNodes.messages.install.error'),
		);
		expect(communityNodesStore.installPackage).not.toHaveBeenCalled();
		expect(track).not.toHaveBeenCalled();
	});

	it('installs a verified package at the npm version from the community node attributes', async () => {
		nodeTypesStore.getCommunityNodeAttributes.mockResolvedValue({
			npmVersion: '2.3.4',
		} as Awaited<ReturnType<typeof nodeTypesStore.getCommunityNodeAttributes>>);
		const { installNode } = useInstallNode();

		const result = await installNode({
			type: 'verified',
			packageName: PACKAGE_NAME,
			nodeType: NODE_TYPE,
		});

		expect(result).toEqual({ success: true, restricted: false });
		expect(nodeTypesStore.getCommunityNodeAttributes).toHaveBeenCalledWith(NODE_TYPE);
		expect(communityNodesStore.installPackage).toHaveBeenCalledWith(PACKAGE_NAME, '2.3.4');
	});

	it('installs a verified package without a version when the node has no attributes', async () => {
		nodeTypesStore.getCommunityNodeAttributes.mockResolvedValue(null);
		const { installNode } = useInstallNode();

		await installNode({ type: 'verified', packageName: PACKAGE_NAME, nodeType: NODE_TYPE });

		expect(communityNodesStore.installPackage).toHaveBeenCalledWith(PACKAGE_NAME, undefined);
	});

	it('installs the latest version of a verified package when unverified packages are enabled', async () => {
		settingsStore.isUnverifiedPackagesEnabled = true;
		const { installNode } = useInstallNode();

		await installNode({ type: 'verified', packageName: PACKAGE_NAME, nodeType: NODE_TYPE });

		expect(nodeTypesStore.getCommunityNodeAttributes).not.toHaveBeenCalled();
		expect(communityNodesStore.installPackage).toHaveBeenCalledWith(PACKAGE_NAME);
	});

	it('installs an unverified package by name only', async () => {
		const { installNode } = useInstallNode();

		await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(communityNodesStore.installPackage).toHaveBeenCalledWith(PACKAGE_NAME);
		expect(nodeTypesStore.getCommunityNodeAttributes).not.toHaveBeenCalled();
	});

	it('tracks the install start when telemetry options are given', async () => {
		const { installNode } = useInstallNode();

		await installNode({
			type: 'unverified',
			packageName: PACKAGE_NAME,
			telemetry: { hasQuickConnect: true, source: 'node creator' },
		});

		expect(track).toHaveBeenCalledWith('user started cnr package install', {
			input_string: PACKAGE_NAME,
			has_quick_connect: true,
			source: 'node creator',
		});
	});

	it('does not track the install when no telemetry options are given', async () => {
		const { installNode } = useInstallNode();

		await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(track).not.toHaveBeenCalled();
	});

	it('refreshes node types, previews, credential types and policies after the install', async () => {
		const { installNode } = useInstallNode();

		await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(nodeTypesStore.getNodeTypes).toHaveBeenCalled();
		expect(nodeTypesStore.fetchCommunityNodePreviews).toHaveBeenCalled();
		expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledWith(true);
		expect(policiesStore.reload).toHaveBeenCalled();
	});

	it('initializes the canvas nodes whose type matches the installed node without the preview token', async () => {
		const matching = { name: 'Example', type: NODE_TYPE };
		workflowDocument.value = {
			allNodes: [matching, { name: 'Other', type: 'n8n-nodes-base.set' }],
		};
		const { installNode } = useInstallNode();

		await installNode({
			type: 'verified',
			packageName: PACKAGE_NAME,
			nodeType: `${NODE_TYPE}-preview`,
		});

		expect(initializeUnknownNodes).toHaveBeenCalledWith([matching]);
	});

	it('does not touch the canvas when the workflow has no nodes', async () => {
		const { installNode } = useInstallNode();

		await installNode({ type: 'verified', packageName: PACKAGE_NAME, nodeType: NODE_TYPE });

		expect(initializeUnknownNodes).not.toHaveBeenCalled();
	});

	it('does not touch the canvas when no node type is given', async () => {
		workflowDocument.value = { allNodes: [{ name: 'Example', type: NODE_TYPE }] };
		const { installNode } = useInstallNode();

		await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(initializeUnknownNodes).not.toHaveBeenCalled();
	});

	it('shows a success toast when no policy restricts the package', async () => {
		const { installNode } = useInstallNode();

		await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(showMessage).toHaveBeenCalledWith({
			title: i18n.baseText('settings.communityNodes.messages.install.success'),
			type: 'success',
		});
	});

	it('shows a warning toast when a policy blocks nodes of the package', async () => {
		communityNodesStore.installPackage.mockResolvedValue(
			installedPackage({
				policyRestrictions: {
					nodeTypes: [{ type: NODE_TYPE, blockedOn: 'instance', optInAvailable: false }],
				},
			}),
		);
		const { installNode } = useInstallNode();

		const result = await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(result).toEqual({ success: true, restricted: false });
		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				title: i18n.baseText('settings.communityNodes.messages.install.success'),
				type: 'warning',
				message: expect.any(String),
			}),
		);
	});

	it('warns about a restricted selected node by its display name and marks the result as restricted', async () => {
		vi.mocked(getNodeItemRestriction).mockReturnValue({ scope: 'project' } as ReturnType<
			typeof getNodeItemRestriction
		>);
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue({ displayName: 'Example Tool' });
		const { installNode } = useInstallNode();

		const result = await installNode({
			type: 'verified',
			packageName: PACKAGE_NAME,
			nodeType: NODE_TYPE,
			selectedNodeType: `${NODE_TYPE}Tool-preview`,
		});

		expect(result).toEqual({ success: true, restricted: true });
		expect(getNodeItemRestriction).toHaveBeenCalledWith(`${NODE_TYPE}Tool`);
		expect(showMessage).toHaveBeenCalledWith({
			title: i18n.baseText('settings.communityNodes.messages.install.success'),
			type: 'warning',
			message: i18n.baseText(
				'settings.communityNodes.messages.install.policyNote.selected.project',
				{ interpolate: { nodeType: 'Example Tool' } },
			),
		});
	});

	it('falls back to the node type name when the restricted selected node has no description', async () => {
		vi.mocked(getNodeItemRestriction).mockReturnValue({ scope: 'instance' } as ReturnType<
			typeof getNodeItemRestriction
		>);
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue(null);
		const { installNode } = useInstallNode();

		await installNode({
			type: 'verified',
			packageName: PACKAGE_NAME,
			nodeType: NODE_TYPE,
			selectedNodeType: NODE_TYPE,
		});

		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'warning',
				message: i18n.baseText(
					'settings.communityNodes.messages.install.policyNote.selected.instance',
					{ interpolate: { nodeType: NODE_TYPE } },
				),
			}),
		);
	});

	it('shows the generic error toast when the install fails', async () => {
		const error = new Error('network down');
		communityNodesStore.installPackage.mockRejectedValue(error);
		const { installNode } = useInstallNode();

		const result = await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(result).toEqual({ success: false, error });
		expect(showError).toHaveBeenCalledWith(
			error,
			i18n.baseText('settings.communityNodes.messages.install.error'),
		);
		expect(showMessage).not.toHaveBeenCalled();
	});

	it('shows the incompatible version toast when the package needs a newer nodes API', async () => {
		const error = Object.assign(new Error('incompatible'), {
			httpStatusCode: 400,
			meta: { requiredNodesApiVersion: 2 },
		});
		communityNodesStore.installPackage.mockRejectedValue(error);
		const { installNode } = useInstallNode();

		await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(showError).toHaveBeenCalledWith(
			error,
			i18n.baseText('settings.communityNodes.messages.install.incompatible.title'),
		);
	});

	it('sets loading while the install runs and resets it afterwards', async () => {
		let resolveInstall: (value: InstalledPackageWithRestrictions) => void = () => {};
		communityNodesStore.installPackage.mockReturnValue(
			new Promise((resolve) => {
				resolveInstall = resolve;
			}),
		);
		const { installNode, loading } = useInstallNode();

		const pending = installNode({ type: 'unverified', packageName: PACKAGE_NAME });
		expect(loading.value).toBe(true);

		resolveInstall(installedPackage());
		await pending;
		expect(loading.value).toBe(false);
	});

	it('resets loading after a failed install', async () => {
		communityNodesStore.installPackage.mockRejectedValue(new Error('fail'));
		const { installNode, loading } = useInstallNode();

		await installNode({ type: 'unverified', packageName: PACKAGE_NAME });

		expect(loading.value).toBe(false);
	});
});
