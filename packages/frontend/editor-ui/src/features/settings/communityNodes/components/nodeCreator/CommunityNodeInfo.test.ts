import { createComponentRenderer } from '@/__tests__/render';
import { useInstalledCommunityPackage } from '../../composables/useInstalledCommunityPackage';
import { type TestingPinia, createTestingPinia } from '@pinia/testing';
import { waitFor } from '@testing-library/vue';
import { setActivePinia } from 'pinia';
import { type ComputedRef, ref } from 'vue';
import type { PublicInstalledPackage } from 'n8n-workflow';
import type { CommunityNodeDetails } from '@/features/shared/nodeCreator/composables/useViewStacks';
import { captureException } from '@sentry/vue';
import CommunityNodeInfo from './CommunityNodeInfo.vue';

vi.mock('@sentry/vue', () => ({
	captureException: vi.fn(),
}));

const defaultUseInstalledCommunityPackage = {
	installedPackage: ref({
		installedVersion: '1.0.0',
		packageName: 'n8n-nodes-test',
	}) as ComputedRef<PublicInstalledPackage>,
	canUpdatePackage: ref(false),
	hasUpdateAvailable: ref(false),
	isCommunityNode: ref(true),
	initInstalledPackage: vi.fn(),
} as unknown as ReturnType<typeof useInstalledCommunityPackage>;

vi.mock('../../composables/useInstalledCommunityPackage', () => ({
	useInstalledCommunityPackage: vi.fn(() => defaultUseInstalledCommunityPackage),
}));

const getCommunityNodeAttributes = vi.fn();

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: vi.fn(() => ({
		getCommunityNodeAttributes,
		communityNodeType: vi.fn(),
		getNodeType: vi.fn(),
		getAllNodeTypes: vi.fn().mockReturnValue({
			nodeTypes: {},
			init: async () => {},
			getByNameAndVersion: () => undefined,
		}),
	})),
}));

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: vi.fn(() => ({
		isAdmin: true,
		isAdminOrOwner: true,
		isInstanceOwner: false,
	})),
}));

vi.mock('@/features/shared/nodeCreator/composables/useViewStacks', () => ({
	useViewStacks: vi.fn(),
}));

vi.mock('@/features/credentials/quickConnect/composables/useQuickConnect', () => ({
	useQuickConnect: vi.fn(() => ({
		getQuickConnectOption: vi.fn(() => undefined),
		getQuickConnectOptionByPackageName: vi.fn(() => undefined),
		getQuickConnectOptionByCredentialTypes: vi.fn(() => undefined),
		connect: vi.fn(),
		cancelConnect: vi.fn(),
	})),
}));

describe('CommunityNodeInfo', () => {
	const renderComponent = createComponentRenderer(CommunityNodeInfo);
	let pinia: TestingPinia;
	let originalFetch: typeof global.fetch;

	const defaultViewStack = {
		communityNodeDetails: {
			description: 'Other node description',
			installed: false,
			key: 'n8n-nodes-preview-test.OtherNode',
			nodeIcon: undefined,
			packageName: 'n8n-nodes-test',
			title: 'Other Node',
		},
		hasSearch: false,
		items: [
			{
				key: 'n8n-nodes-preview-test.OtherNode',
				properties: {
					defaults: {
						name: 'OtherNode',
					},
					description: 'Other node description',
					displayName: 'Other Node',
					group: ['transform'],
					name: 'n8n-nodes-preview-test.OtherNode',
					outputs: ['main'],
				},
				subcategory: '*',
				type: 'node',
				uuid: 'n8n-nodes-preview-test.OtherNode-32f238f0-2b05-47ce-b43d-7fab6d7ba3cb',
			},
		],
		mode: 'community-node',
		rootView: undefined,
		subcategory: 'Other Node',
		title: 'Node details',
	};

	beforeEach(async () => {
		pinia = createTestingPinia();
		setActivePinia(pinia);

		originalFetch = global.fetch;
		global.fetch = vi.fn();

		const { useViewStacks } = await import(
			'@/features/shared/nodeCreator/composables/useViewStacks'
		);
		vi.mocked(useViewStacks).mockReturnValue({
			activeViewStack: defaultViewStack,
		} as ReturnType<typeof useViewStacks>);
	});

	afterEach(() => {
		global.fetch = originalFetch;
		vi.resetAllMocks();
	});

	it('should render correctly with communityNodeAttributes', async () => {
		getCommunityNodeAttributes.mockResolvedValue({
			npmVersion: '1.0.0',
			authorName: 'contributor',
			numberOfDownloads: 9999,
			nodeVersions: [{ npmVersion: '1.0.0' }],
		});

		vi.mocked(useInstalledCommunityPackage).mockReturnValue({
			...defaultUseInstalledCommunityPackage,
			installedPackage: ref({
				installedVersion: '1.0.0',
				packageName: 'n8n-nodes-test',
			}) as ComputedRef<PublicInstalledPackage>,
		});

		const wrapper = renderComponent({ pinia });

		await waitFor(() => expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument());

		expect(wrapper.container.querySelector('.description')?.textContent).toEqual(
			'Other node description',
		);
		expect(wrapper.getByTestId('verified-tag').textContent).toEqual('Verified');
		expect(wrapper.getByTestId('number-of-downloads').textContent).toEqual('9,999');
		expect(wrapper.getByTestId('publisher-name').textContent).toEqual('contributor');
	});

	it('should display update notice, should show verified badge for older versions', async () => {
		const { useViewStacks } = await import(
			'@/features/shared/nodeCreator/composables/useViewStacks'
		);
		vi.mocked(useViewStacks).mockReturnValue({
			activeViewStack: {
				...defaultViewStack,
				communityNodeDetails: {
					...defaultViewStack.communityNodeDetails,
					installed: true,
				} as CommunityNodeDetails,
			},
		} as ReturnType<typeof useViewStacks>);

		getCommunityNodeAttributes.mockResolvedValue({
			npmVersion: '1.0.0',
			authorName: 'contributor',
			numberOfDownloads: 9999,
			nodeVersions: [{ npmVersion: '1.0.0' }, { npmVersion: '0.0.9' }],
		});
		vi.mocked(useInstalledCommunityPackage).mockReturnValue({
			...defaultUseInstalledCommunityPackage,
			canUpdatePackage: ref(true) as ComputedRef<boolean>,
			hasUpdateAvailable: ref(true) as ComputedRef<boolean>,
			installedPackage: ref({
				installedVersion: '0.0.9',
				packageName: 'n8n-nodes-test',
				updateAvailable: '1.0.1',
			}) as ComputedRef<PublicInstalledPackage>,
		});

		const wrapper = renderComponent({ pinia });

		await waitFor(() => expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument());

		expect(wrapper.container.querySelector('.description')?.textContent).toEqual(
			'Other node description',
		);
		expect(wrapper.getByTestId('verified-tag').textContent).toEqual('Verified');
		expect(wrapper.getByTestId('number-of-downloads').textContent).toEqual('9,999');
		expect(wrapper.getByTestId('publisher-name').textContent).toEqual('contributor');
		expect(
			wrapper.getByTestId('update-available').querySelector('.n8n-text')?.textContent?.trim(),
		).toEqual('A new node package version is available');
	});

	it('should not display update notice when the user cannot update packages', async () => {
		const { useViewStacks } = await import(
			'@/features/shared/nodeCreator/composables/useViewStacks'
		);
		vi.mocked(useViewStacks).mockReturnValue({
			activeViewStack: {
				...defaultViewStack,
				communityNodeDetails: {
					...defaultViewStack.communityNodeDetails,
					installed: true,
				} as CommunityNodeDetails,
			},
		} as ReturnType<typeof useViewStacks>);

		getCommunityNodeAttributes.mockResolvedValue({
			npmVersion: '1.0.0',
			authorName: 'contributor',
			numberOfDownloads: 9999,
			nodeVersions: [{ npmVersion: '1.0.0' }, { npmVersion: '0.0.9' }],
		});
		vi.mocked(useInstalledCommunityPackage).mockReturnValue({
			...defaultUseInstalledCommunityPackage,
			hasUpdateAvailable: ref(true) as ComputedRef<boolean>,
			installedPackage: ref({
				installedVersion: '0.0.9',
				packageName: 'n8n-nodes-test',
				updateAvailable: '1.0.1',
			}) as ComputedRef<PublicInstalledPackage>,
		});

		const wrapper = renderComponent({ pinia });

		await waitFor(() => expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument());

		expect(wrapper.queryByTestId('update-available')).not.toBeInTheDocument();
	});

	it('should render correctly with fetched info', async () => {
		const packageData = {
			maintainers: [{ name: 'testAuthor' }],
		};

		const downloadsData = {
			downloads: [
				{ downloads: 10, day: '2023-01-01' },
				{ downloads: 20, day: '2023-01-02' },
				{ downloads: 30, day: '2023-01-03' },
			],
		};

		// Set up the fetch mock to return different responses based on URL
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: RequestInfo | URL) => {
				if (typeof url === 'string' && url.includes('registry.npmjs.org')) {
					return {
						ok: true,
						json: async () => packageData,
					};
				}

				if (typeof url === 'string' && url.includes('api.npmjs.org/downloads')) {
					return {
						ok: true,
						json: async () => downloadsData,
					};
				}

				return {
					ok: false,
					json: async () => ({}),
				};
			}),
		);

		getCommunityNodeAttributes.mockResolvedValue(null);

		const wrapper = renderComponent({ pinia });

		await waitFor(() => expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument());

		expect(wrapper.container.querySelector('.description')?.textContent).toEqual(
			'Other node description',
		);

		expect(wrapper.getByTestId('number-of-downloads').textContent).toEqual('60');
		expect(wrapper.getByTestId('publisher-name').textContent).toEqual('testAuthor');
	});

	it('should not report to Sentry when npm registry metadata or downloads fetch fails', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({ ok: false, json: async () => ({}) })
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({ maintainers: [{ name: 'testAuthor' }] }),
			})
			.mockResolvedValueOnce({ ok: false, json: async () => ({}) })
			.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		vi.stubGlobal('fetch', fetchMock);
		getCommunityNodeAttributes.mockResolvedValue(null);

		const firstRender = renderComponent({ pinia });
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(firstRender.queryByTestId('publisher-name')).not.toBeInTheDocument();

		const secondRender = renderComponent({ pinia });
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		expect(secondRender.getByTestId('publisher-name').textContent).toEqual('testAuthor');
		expect(secondRender.queryByTestId('number-of-downloads')).not.toBeInTheDocument();

		renderComponent({ pinia });
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

		expect(captureException).not.toHaveBeenCalled();
	});

	describe('Quick connect', () => {
		beforeEach(() => {
			getCommunityNodeAttributes.mockResolvedValue({
				npmVersion: '1.0.0',
				authorName: 'contributor',
				numberOfDownloads: 9999,
				nodeVersions: [{ npmVersion: '1.0.0' }],
			});

			vi.mocked(useInstalledCommunityPackage).mockReturnValue({
				...defaultUseInstalledCommunityPackage,
				installedPackage: ref({
					installedVersion: '1.0.0',
					packageName: 'n8n-nodes-test',
				}) as ComputedRef<PublicInstalledPackage>,
			});
		});

		describe('Quick connect disabled', () => {
			it('should not display quick connect tag when disabled', async () => {
				const wrapper = renderComponent({ pinia });

				await waitFor(() =>
					expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument(),
				);
				expect(wrapper.queryByText(/Quick connect/)).not.toBeInTheDocument();
			});

			it('should not display quick connect banner when disabled', async () => {
				const wrapper = renderComponent({ pinia });

				await waitFor(() =>
					expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument(),
				);
				expect(wrapper.queryByTestId('quick-connect-banner')).not.toBeInTheDocument();
			});
		});

		describe('Quick connect enabled', () => {
			beforeEach(async () => {
				const { useQuickConnect } = await import(
					'@/features/credentials/quickConnect/composables/useQuickConnect'
				);
				const quickConnectOptionData = {
					packageName: 'n8n-nodes-test',
					credentialType: 'some-credentials',
					text: 'This packages provides trial access',
					quickConnectType: 'manual',
					serviceName: 'Test service',
				};
				vi.mocked(useQuickConnect).mockReturnValue({
					getQuickConnectOption: vi.fn(() => quickConnectOptionData),
					getQuickConnectOptionByPackageName: vi.fn(() => quickConnectOptionData),
					getQuickConnectOptionByCredentialTypes: vi.fn(() => quickConnectOptionData),
					connect: vi.fn(),
					cancelConnect: vi.fn(),
				} as unknown as ReturnType<typeof useQuickConnect>);
			});

			it('should display quick connect tag', async () => {
				const wrapper = renderComponent({ pinia });

				await waitFor(() =>
					expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument(),
				);
				expect(wrapper.queryByText(/Quick connect/)).toBeInTheDocument();
			});

			it('should display quick connect banner', async () => {
				const wrapper = renderComponent({ pinia });

				await waitFor(() =>
					expect(wrapper.queryByTestId('number-of-downloads')).toBeInTheDocument(),
				);
				expect(wrapper.queryByTestId('quick-connect-banner')).toHaveTextContent(
					'This packages provides trial access',
				);
			});
		});
	});
});
