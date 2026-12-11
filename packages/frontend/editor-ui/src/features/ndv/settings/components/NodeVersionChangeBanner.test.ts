import { fireEvent, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import type { FrontendModuleSettings } from '@n8n/api-types';
import { NodeConnectionTypes, type INodeProperties, type INodeTypeDescription } from 'n8n-workflow';
import { createTestNode } from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	InstanceAiEditorCapabilityKey,
	type InstanceAiEditorCapability,
} from '@/app/composables/useInstanceAiEditorCapability';
import {
	HTTP_REQUEST_NODE_TYPE,
	HTTP_REQUEST_TOOL_NODE_TYPE,
	SET_NODE_TYPE,
} from '@/app/constants';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { MASK } from '@/app/utils/maskSecret';
import type { NodeVersionChange } from '@/features/ndv/shared/ndv.types';
import NodeVersionChangeBanner from './NodeVersionChangeBanner.vue';

const editorContext = vi.hoisted(() => ({ instanceAi: true }));

vi.mock('@/app/composables/useEditorContext', async () => {
	const { computed } = await import('vue');
	return {
		useEditorContext: () => ({ instanceAi: computed(() => editorContext.instanceAi) }),
	};
});

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', async () => {
	const { computed } = await import('vue');
	const { useSettingsStore } = await import('@n8n/stores/settings.store');
	return {
		useInstanceAiReady: () => {
			const settingsStore = useSettingsStore();
			return computed(() => settingsStore.moduleSettings['instance-ai']?.setupCompleted === true);
		},
	};
});

const NODE_TYPE = 'n8n-nodes-base.versionedNode';
const FIX_BUTTON = 'node-version-change-fix-with-assistant';

const describeVersion = (version: number, properties: INodeProperties[]): INodeTypeDescription => ({
	displayName: 'Versioned Node',
	name: NODE_TYPE,
	group: ['transform'],
	description: '',
	version,
	defaults: { name: 'Versioned Node' },
	inputs: ['main'],
	outputs: ['main'],
	properties,
});

const typeV1 = describeVersion(1, [
	{
		displayName: 'Mode',
		name: 'mode',
		type: 'options',
		default: 'a',
		options: [
			{ name: 'Alpha (old)', value: 'a' },
			{ name: 'Beta (old)', value: 'b' },
		],
	},
	{ displayName: 'Verbose', name: 'verbose', type: 'boolean', default: false },
	{
		displayName: 'Auth',
		name: 'auth',
		type: 'collection',
		default: {},
		options: [
			{ displayName: 'User', name: 'user', type: 'string', default: '' },
			{
				displayName: 'Password',
				name: 'password',
				type: 'string',
				typeOptions: { password: true },
				default: '',
			},
		],
	},
]);

const typeV2 = describeVersion(2, [
	{
		displayName: 'Mode',
		name: 'mode',
		type: 'options',
		default: 'b',
		options: [
			{ name: 'Alpha (new)', value: 'a' },
			{ name: 'Beta (new)', value: 'b' },
		],
	},
	{ displayName: 'Verbose', name: 'verbose', type: 'boolean', default: true },
	{ displayName: 'Token', name: 'token', type: 'string', default: '', required: true },
	{
		displayName: 'Authentication',
		name: 'authentication',
		type: 'options',
		default: 'none',
		options: [
			{ name: 'None', value: 'none' },
			{ name: 'Basic Auth', value: 'basicAuth' },
		],
	},
	{
		displayName: 'API Key',
		name: 'apiKey',
		type: 'string',
		typeOptions: { password: true },
		default: '',
	},
	{
		displayName: 'Headers',
		name: 'headers',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		default: {},
		options: [
			{
				displayName: 'Header',
				name: 'header',
				values: [
					{
						displayName: 'Header Name',
						name: 'headerName',
						type: 'string',
						default: '',
						required: true,
					},
				],
			},
		],
	},
	{
		displayName: 'Query Parameters',
		name: 'queryParameters',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		default: {},
		options: [
			{
				displayName: 'Parameter',
				name: 'parameter',
				values: [
					{
						// Shares its name with the field in Headers
						displayName: 'Parameter Name',
						name: 'headerName',
						type: 'string',
						default: '',
						required: true,
					},
				],
			},
		],
	},
]);
typeV2.credentials = [
	{ name: 'httpBasicAuth', displayOptions: { show: { authentication: ['basicAuth'] } } },
];

const setAside: NodeVersionChange['setAside'] = [
	{ name: 'legacyField', path: ['legacyField'], displayName: 'Legacy Field', value: 'abc' },
	{
		name: 'rules.values[0].kind',
		path: ['rules', 'values', 0, 'kind'],
		displayName: 'Kind',
		value: 'x',
	},
	{
		name: 'rules.values[1].kind',
		path: ['rules', 'values', 1, 'kind'],
		displayName: 'Kind',
		value: 'y',
	},
];

const changedDefaults: NodeVersionChange['changedDefaults'] = [
	{ name: 'mode', displayName: 'Mode', oldDefault: 'a', newDefault: 'b' },
	{ name: 'verbose', displayName: 'Verbose', oldDefault: false, newDefault: true },
];

const RED_HEADLINE = 'Updated to version 2. Set the highlighted parameters below.';
const AUTHENTICATION_HEADLINE = 'Updated to version 2. Set the authentication again.';
const GREEN_HEADLINE = 'Updated to version 2. All parameters are set.';
const CLOSING_LINE = 'This version can also change how the node behaves.';

const NOTES_LINK = 'node-version-change-notes-link';

const describeDocumented = (name: string, version: number, slug: string): INodeTypeDescription => ({
	...describeVersion(version, []),
	name,
	codex: {
		resources: {
			primaryDocumentation: [
				{ url: `https://docs.n8n.io/integrations/builtin/core-nodes/${slug}/` },
			],
		},
	},
});

const main = (node: string, index = 0) => ({ node, type: NodeConnectionTypes.Main, index });

const basicAuth = { httpBasicAuth: { id: '1', name: 'My Basic Auth' } };
const droppedCredentials = ['httpBasicAuth'];
const CREDENTIAL_HINT = 'The credential My Basic Auth is no longer used by this node.';

const renderComponent = createComponentRenderer(NodeVersionChangeBanner);

const renderBanner = (
	change: Partial<NodeVersionChange> = {},
	nodeOverrides: Parameters<typeof createTestNode>[0] = {},
	{
		capability = {},
		dataSharing = true,
		setupCompleted = true,
		nodeType = typeV2,
	}: {
		nodeType?: INodeTypeDescription;
		capability?: InstanceAiEditorCapability;
		dataSharing?: boolean;
		setupCompleted?: boolean;
	} = {},
) => {
	const pinia = createTestingPinia({ stubActions: false });
	useNodeTypesStore(pinia).setNodeTypes([typeV1, typeV2]);
	mockedStore(useSettingsStore).isAiDataSharingEnabled = dataSharing;
	useSettingsStore(pinia).moduleSettings = {
		'instance-ai': { setupCompleted },
	} as FrontendModuleSettings;

	return renderComponent({
		pinia,
		global: { provide: { [InstanceAiEditorCapabilityKey as symbol]: capability } },
		props: {
			node: createTestNode({
				type: NODE_TYPE,
				typeVersion: 2,
				parameters: { token: 'set' },
				...nodeOverrides,
			}),
			nodeType,
			change: {
				setAside: [],
				changedDefaults: [],
				removedConnections: [],
				droppedCredentials: [],
				fromVersion: 1,
				toVersion: 2,
				...change,
			},
		},
	});
};

/** The label and the value chips of each row. */
const rowTexts = (bucket: HTMLElement) =>
	within(bucket)
		.getAllByRole('listitem')
		.map((row) => Array.from(row.children, (part) => part.textContent));

const RED = { parameters: { token: '' } };

describe('NodeVersionChangeBanner', () => {
	beforeEach(() => {
		editorContext.instanceAi = true;
	});

	it('lists the values that did not carry over and the defaults that changed', () => {
		const { getByTestId } = renderBanner({ setAside, changedDefaults });

		const setAsideBucket = getByTestId('node-version-change-set-aside');
		expect(setAsideBucket.querySelector('summary')).toHaveTextContent("3 values didn't carry over");
		// Two rows share the label "Kind", so a nested row shows its full name.
		expect(rowTexts(setAsideBucket)).toEqual([
			['Legacy Field', 'abc'],
			['rules.values[0].kind', 'x'],
			['rules.values[1].kind', 'y'],
		]);

		const defaultsBucket = getByTestId('node-version-change-defaults');
		expect(defaultsBucket.querySelector('summary')).toHaveTextContent('2 defaults changed');
		// Each option label comes from the description of its own version.
		expect(rowTexts(defaultsBucket)).toEqual([
			['Mode', 'Alpha (old)', '→', 'Beta (new)'],
			['Verbose', 'Off', '→', 'On'],
		]);
	});

	it('shows only the bucket that has entries', () => {
		const { getByTestId, queryByTestId } = renderBanner({
			changedDefaults: changedDefaults.slice(0, 1),
		});

		expect(getByTestId('node-version-change-defaults').querySelector('summary')).toHaveTextContent(
			'1 default changed',
		);
		expect(queryByTestId('node-version-change-set-aside')).not.toBeInTheDocument();
	});

	it('leaves out an empty value that did not carry over', () => {
		const { getByTestId } = renderBanner({
			setAside: [
				setAside[0],
				{ name: 'attachments', path: ['attachments'], displayName: 'Attachments', value: [] },
				{ name: 'note', path: ['note'], displayName: 'Note', value: '' },
				{ name: 'retries', path: ['retries'], displayName: 'Retries', value: 0 },
			],
		});

		const bucket = getByTestId('node-version-change-set-aside');
		expect(bucket.querySelector('summary')).toHaveTextContent("2 values didn't carry over");
		expect(bucket).not.toHaveTextContent('Attachments');
		expect(bucket).toHaveTextContent('Retries');
	});

	it('shows no bucket when everything carried over', () => {
		const { getByTestId } = renderBanner();

		const banner = getByTestId('node-version-change-banner');
		expect(banner).toHaveTextContent(GREEN_HEADLINE);
		expect(banner.querySelector('details')).toBeNull();
	});

	it('keeps the buckets and the closing line when all parameters are set', () => {
		const { getByTestId } = renderBanner({ setAside, changedDefaults });

		const banner = getByTestId('node-version-change-banner');
		expect(banner).toHaveTextContent('Updated to version 2.');
		expect(banner).not.toHaveTextContent(GREEN_HEADLINE);
		expect(banner).toHaveTextContent(CLOSING_LINE);
		expect(banner.querySelectorAll('details')).toHaveLength(2);
	});

	it('keeps the green headline when only a default changed', () => {
		const { getByTestId } = renderBanner({ changedDefaults });

		expect(getByTestId('node-version-change-banner')).toHaveTextContent(GREEN_HEADLINE);
	});

	it('asks for the highlighted parameters while a required parameter is empty', () => {
		const { getByTestId } = renderBanner({}, { parameters: { token: '' } });

		const banner = getByTestId('node-version-change-banner');
		expect(banner).toHaveTextContent(RED_HEADLINE);
		expect(banner).toHaveTextContent(CLOSING_LINE);
	});

	it('lists the fields that need attention', () => {
		const { getByTestId } = renderBanner({}, { parameters: { token: '' } });

		const bucket = getByTestId('node-version-change-needs-attention');
		expect(bucket.querySelector('summary')).toHaveTextContent('1 field needs attention');
		expect(rowTexts(bucket)).toEqual([['Token']]);
	});

	it('lists a required field inside a collection under its top-level parameter', () => {
		const { getByTestId } = renderBanner(
			{},
			{ parameters: { token: 'set', headers: { header: [{ headerName: '' }] } } },
		);

		const bucket = getByTestId('node-version-change-needs-attention');
		expect(rowTexts(bucket)).toEqual([['Headers']]);
	});

	it('names the collection that fails when two collections share a field name', () => {
		const { getByTestId } = renderBanner(
			{},
			{
				parameters: {
					token: 'set',
					headers: { header: [{ headerName: 'X-Id' }] },
					queryParameters: { parameter: [{ headerName: '' }] },
				},
			},
		);

		const bucket = getByTestId('node-version-change-needs-attention');
		expect(rowTexts(bucket)).toEqual([['Query Parameters']]);
	});

	it('shows no fields that need attention when all parameters are set', () => {
		const { queryByTestId } = renderBanner();

		expect(queryByTestId('node-version-change-needs-attention')).not.toBeInTheDocument();
	});

	it('still asks for the highlighted parameters on a disabled node', () => {
		const { getByTestId } = renderBanner({}, { parameters: { token: '' }, disabled: true });

		expect(getByTestId('node-version-change-banner')).toHaveTextContent(RED_HEADLINE);
	});

	it('masks a password inside a collection that did not carry over', () => {
		const { getByTestId, queryByText } = renderBanner({
			setAside: [
				{
					name: 'auth',
					path: ['auth'],
					displayName: 'Auth',
					value: { user: 'bob', password: 'hunter2' },
				},
			],
		});

		const bucket = getByTestId('node-version-change-set-aside');
		expect(bucket.querySelector('summary')).toHaveTextContent("1 value didn't carry over");
		expect(rowTexts(bucket)).toEqual([['Auth', `{"user":"bob","password":"${MASK}"}`]]);
		expect(queryByText(/hunter2/)).not.toBeInTheDocument();
	});

	it('masks a value that is a password only in the new version', () => {
		const { getByTestId, queryByText } = renderBanner({
			setAside: [
				{ name: 'apiKey', path: ['apiKey'], displayName: 'API Key', value: 'sk-live-123' },
			],
		});

		expect(rowTexts(getByTestId('node-version-change-set-aside'))).toEqual([['API Key', MASK]]);
		expect(queryByText(/sk-live-123/)).not.toBeInTheDocument();
	});

	it('masks the old and new default of a password parameter', () => {
		const { getByTestId, queryByText } = renderBanner({
			changedDefaults: [
				{ name: 'apiKey', displayName: 'API Key', oldDefault: 'old-key', newDefault: 'new-key' },
			],
		});

		const [row] = rowTexts(getByTestId('node-version-change-defaults'));
		expect(row.filter((text) => text === MASK)).toHaveLength(2);
		expect(queryByText(/-key/)).not.toBeInTheDocument();
	});

	it('masks every value that did not carry over when the old version has no description', () => {
		const { getByTestId, queryByText } = renderBanner({ setAside, fromVersion: 9 });

		expect(rowTexts(getByTestId('node-version-change-set-aside'))).toEqual([
			['Legacy Field', MASK],
			['rules.values[0].kind', MASK],
			['rules.values[1].kind', MASK],
		]);
		expect(queryByText('abc')).not.toBeInTheDocument();
	});

	it('lists a removed connection on the output side', () => {
		const { getByTestId } = renderBanner({
			removedConnections: [[main('Switch', 1), main('Slack')]],
		});

		const bucket = getByTestId('node-version-change-connections');
		expect(bucket.querySelector('summary')).toHaveTextContent('1 connection removed');
		expect(rowTexts(bucket)).toEqual([['Switch', '→', 'Slack']]);
	});

	it('lists a removed connection on the input side', () => {
		const { getByTestId } = renderBanner({
			removedConnections: [
				[main('Set'), main('Merge', 1)],
				[main('Edit'), main('Merge', 2)],
			],
		});

		const bucket = getByTestId('node-version-change-connections');
		expect(bucket.querySelector('summary')).toHaveTextContent('2 connections removed');
		expect(rowTexts(bucket)).toEqual([
			['Set', '→', 'Merge'],
			['Edit', '→', 'Merge'],
		]);
	});

	it('keeps the headline when only connections were removed', () => {
		const { getByTestId } = renderBanner({
			removedConnections: [[main('Switch', 1), main('Slack')]],
		});

		expect(getByTestId('node-version-change-banner')).toHaveTextContent(GREEN_HEADLINE);
		expect(getByTestId('node-version-change-connections')).toBeInTheDocument();
	});

	it('names a credential that the node no longer uses until the node uses it again', async () => {
		const { getByTestId, queryByTestId, rerender } = renderBanner(
			{ droppedCredentials },
			{ credentials: basicAuth },
		);

		const banner = getByTestId('node-version-change-banner');
		expect(getByTestId('node-version-change-unused-credential')).toHaveTextContent(CREDENTIAL_HINT);
		expect(banner).toHaveTextContent(AUTHENTICATION_HEADLINE);

		await rerender({
			node: createTestNode({
				type: NODE_TYPE,
				typeVersion: 2,
				parameters: { token: 'set', authentication: 'basicAuth' },
				credentials: basicAuth,
			}),
		});

		expect(queryByTestId('node-version-change-unused-credential')).not.toBeInTheDocument();
		expect(banner).toHaveTextContent(GREEN_HEADLINE);
	});

	it('shows no credential line when the credential is not on the node', () => {
		const { getByTestId, queryByTestId } = renderBanner({ droppedCredentials });

		expect(queryByTestId('node-version-change-unused-credential')).not.toBeInTheDocument();
		expect(getByTestId('node-version-change-banner')).toHaveTextContent(GREEN_HEADLINE);
	});

	it('asks for the highlighted parameters first when a credential is also unused', () => {
		const { getByTestId } = renderBanner(
			{ droppedCredentials },
			{ parameters: { token: '' }, credentials: basicAuth },
		);

		expect(getByTestId('node-version-change-banner')).toHaveTextContent(RED_HEADLINE);
		expect(getByTestId('node-version-change-unused-credential')).toHaveTextContent(CREDENTIAL_HINT);
	});

	describe('version notes link', () => {
		it('links to the version on the notes subpage', () => {
			const { getByTestId } = renderBanner(
				{},
				{ type: HTTP_REQUEST_NODE_TYPE, typeVersion: 4.5 },
				{
					nodeType: describeDocumented(HTTP_REQUEST_NODE_TYPE, 4.5, 'n8n-nodes-base.httprequest'),
				},
			);

			const link = getByTestId(NOTES_LINK);
			expect(link).toHaveTextContent('Read what changed');
			expect(link).toHaveAttribute('target', '_blank');

			const url = new URL(link.getAttribute('href') ?? '');
			expect(url.origin).toBe('https://docs.n8n.io');
			expect(url.pathname).toBe(
				'/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/version-history',
			);
			expect(url.hash).toBe('#node-version-4.5');
			expect(url.searchParams.get('utm_source')).toBe('n8n_app');
			expect(url.searchParams.get('utm_medium')).toBe('node_version_change_banner');
		});

		it('links to the version on the node page', () => {
			const { getByTestId } = renderBanner(
				{},
				{ type: SET_NODE_TYPE, typeVersion: 3.4 },
				{ nodeType: describeDocumented(SET_NODE_TYPE, 3.4, 'n8n-nodes-base.set') },
			);

			const url = new URL(getByTestId(NOTES_LINK).getAttribute('href') ?? '');
			expect(url.pathname).toBe('/integrations/builtin/core-nodes/n8n-nodes-base.set/');
			expect(url.hash).toBe('#node-version-3.4');
		});

		it('shows no link for a node type that is not in the list', () => {
			const { getByTestId, queryByTestId } = renderBanner();

			expect(getByTestId('node-version-change-banner')).toHaveTextContent(CLOSING_LINE);
			expect(queryByTestId(NOTES_LINK)).not.toBeInTheDocument();
		});

		it('shows no link for an unlisted node type that has a docs page', () => {
			const { queryByTestId } = renderBanner(
				{},
				{ type: HTTP_REQUEST_TOOL_NODE_TYPE, typeVersion: 4.5 },
				{
					nodeType: describeDocumented(
						HTTP_REQUEST_TOOL_NODE_TYPE,
						4.5,
						'n8n-nodes-base.httprequest',
					),
				},
			);

			expect(queryByTestId(NOTES_LINK)).not.toBeInTheDocument();
		});
	});

	describe('undo', () => {
		it('emits undo from a button', async () => {
			const { getByTestId, emitted, rerender } = renderBanner();
			await rerender({ canUndo: true });

			const undo = getByTestId('node-version-change-undo');
			expect(undo.tagName).toBe('BUTTON');
			expect(undo).toHaveAttribute('type', 'button');
			expect(undo).toHaveTextContent('Undo');
			expect(undo).toHaveAttribute('aria-label', 'Undo version change');
			await fireEvent.click(undo);

			expect(emitted('undo')).toEqual([[]]);
		});

		it('has no undo button when the change cannot be undone', () => {
			const { getByTestId, queryByTestId } = renderBanner();

			expect(queryByTestId('node-version-change-undo')).not.toBeInTheDocument();
			expect(getByTestId('node-version-change-banner')).toHaveTextContent(GREEN_HEADLINE);
		});
	});

	describe('Fix with Assistant', () => {
		it('shows the button while a parameter needs a value', () => {
			const { getByTestId } = renderBanner({}, RED, { capability: { openWorkflow: vi.fn() } });

			expect(getByTestId(FIX_BUTTON)).toHaveTextContent('Fix with Assistant');
		});

		it('hides the button when the assistant is off', () => {
			editorContext.instanceAi = false;
			const { queryByTestId } = renderBanner({}, RED, { capability: { openWorkflow: vi.fn() } });

			expect(queryByTestId(FIX_BUTTON)).not.toBeInTheDocument();
		});

		it('hides the button until the assistant setup is complete', () => {
			const { queryByTestId } = renderBanner({}, RED, {
				capability: { openWorkflow: vi.fn() },
				setupCompleted: false,
			});

			expect(queryByTestId(FIX_BUTTON)).not.toBeInTheDocument();
		});

		it('hides the button when the host cannot open the workflow', () => {
			const { queryByTestId } = renderBanner({}, RED);

			expect(queryByTestId(FIX_BUTTON)).not.toBeInTheDocument();
		});

		it('shows the button when values did not carry over and all parameters are set', () => {
			const { getByTestId } = renderBanner(
				{ setAside },
				{},
				{ capability: { openWorkflow: vi.fn() } },
			);

			expect(getByTestId(FIX_BUTTON)).toBeInTheDocument();
		});

		it('hides the button when only an empty value did not carry over', () => {
			const { queryByTestId } = renderBanner(
				{ setAside: [{ name: 'note', path: ['note'], displayName: 'Note', value: '' }] },
				{},
				{ capability: { openWorkflow: vi.fn() } },
			);

			expect(queryByTestId(FIX_BUTTON)).not.toBeInTheDocument();
		});

		it('hides the button when all parameters are set', () => {
			const { queryByTestId } = renderBanner({}, {}, { capability: { openWorkflow: vi.fn() } });

			expect(queryByTestId(FIX_BUTTON)).not.toBeInTheDocument();
		});

		it('hides the button when parameter values are not shared with the assistant', () => {
			const { queryByTestId } = renderBanner({}, RED, {
				capability: { openWorkflow: vi.fn() },
				dataSharing: false,
			});

			expect(queryByTestId(FIX_BUTTON)).not.toBeInTheDocument();
		});

		it('sends the masked summary of the version change to the assistant', async () => {
			const openWorkflow = vi.fn().mockResolvedValue(undefined);
			const { getByTestId } = renderBanner(
				{
					setAside: [
						...setAside,
						{
							name: 'auth',
							path: ['auth'],
							displayName: 'Auth',
							value: { user: 'bob', password: 'hunter2' },
						},
					],
					changedDefaults,
				},
				{ ...RED, name: 'My Node' },
				{ capability: { openWorkflow } },
			);

			await userEvent.click(within(getByTestId(FIX_BUTTON)).getByRole('button'));

			expect(openWorkflow).toHaveBeenCalledWith('node_version_banner', {
				message: [
					'I updated the "My Node" node from version 1 to version 2. Help me set the parameters that still need a value.',
					'',
					'Fields that still need a value:',
					'- Token',
					'',
					'Values that did not carry over:',
					'- Legacy Field ("legacyField"): "abc"',
					'- "rules.values[0].kind": "x"',
					'- "rules.values[1].kind": "y"',
					`- Auth ("auth"): "{\\"user\\":\\"bob\\",\\"password\\":\\"${MASK}\\"}"`,
					'',
					'Defaults that changed:',
					'- Mode: "Alpha (old)" -> "Beta (new)"',
					'- Verbose: "Off" -> "On"',
				].join('\n'),
				prefillType: 'handoff_node_version_change',
			});
		});

		it('opens the assistant once when the button is clicked twice', async () => {
			let finish = () => {};
			const openWorkflow = vi.fn(
				async () =>
					await new Promise<void>((resolve) => {
						finish = resolve;
					}),
			);
			const { getByTestId } = renderBanner({}, RED, { capability: { openWorkflow } });
			const button = within(getByTestId(FIX_BUTTON)).getByRole('button');

			await userEvent.click(button);
			await userEvent.click(button);
			expect(openWorkflow).toHaveBeenCalledTimes(1);

			finish();
			await userEvent.click(button);

			expect(openWorkflow).toHaveBeenCalledTimes(2);
		});
	});
});
