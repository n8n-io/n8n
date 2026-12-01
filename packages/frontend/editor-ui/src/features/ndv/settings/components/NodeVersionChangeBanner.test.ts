import { within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import type { INodeProperties, INodeTypeDescription } from 'n8n-workflow';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestNode } from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import {
	InstanceAiEditorCapabilityKey,
	type InstanceAiEditorCapability,
} from '@/app/composables/useInstanceAiEditorCapability';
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
		displayName: 'API Key',
		name: 'apiKey',
		type: 'string',
		typeOptions: { password: true },
		default: '',
	},
]);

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
const GREEN_HEADLINE = 'Updated to version 2. All parameters are set.';
const CLOSING_LINE = 'This version can also change how the node behaves.';

const renderComponent = createComponentRenderer(NodeVersionChangeBanner);

const renderBanner = (
	change: Partial<NodeVersionChange> = {},
	nodeOverrides: Parameters<typeof createTestNode>[0] = {},
	{
		capability = {},
		dataSharing = true,
	}: { capability?: InstanceAiEditorCapability; dataSharing?: boolean } = {},
) => {
	const pinia = createTestingPinia({ stubActions: false });
	useNodeTypesStore(pinia).setNodeTypes([typeV1, typeV2]);
	mockedStore(useSettingsStore).isAiDataSharingEnabled = dataSharing;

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
			nodeType: typeV2,
			change: { setAside: [], changedDefaults: [], fromVersion: 1, ...change },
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
		expect(banner).toHaveTextContent(GREEN_HEADLINE);
		expect(banner).toHaveTextContent(CLOSING_LINE);
		expect(banner.querySelectorAll('details')).toHaveLength(2);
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

		it('hides the button when the host cannot open the workflow', () => {
			const { queryByTestId } = renderBanner({}, RED);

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
					'- Legacy Field (legacyField): "abc"',
					'- rules.values[0].kind: "x"',
					'- rules.values[1].kind: "y"',
					`- Auth (auth): "{\\"user\\":\\"bob\\",\\"password\\":\\"${MASK}\\"}"`,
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
