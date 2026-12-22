import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';

type Extra = Partial<INodeProperties>;

export const string = (displayName: string, name: string, extra: Extra = {}): INodeProperties => ({
	displayName,
	name,
	type: 'string',
	default: '',
	...extra,
});

export const text = (displayName: string, name: string, extra: Extra = {}) =>
	string(displayName, name, { typeOptions: { rows: 4 }, ...extra });

export const number = (displayName: string, name: string, extra: Extra = {}): INodeProperties => ({
	displayName,
	name,
	type: 'number',
	default: 0,
	...extra,
});

export const dateTime = (
	displayName: string,
	name: string,
	extra: Extra = {},
): INodeProperties => ({
	displayName,
	name,
	type: 'dateTime',
	default: '',
	...extra,
});

/** Use for fields that Linear stores as `TimelessDate` (YYYY-MM-DD) */
export const date = (displayName: string, name: string, extra: Extra = {}) =>
	dateTime(displayName, name, { typeOptions: { dateOnly: true }, ...extra });

export const options = (
	displayName: string,
	name: string,
	values: INodePropertyOptions[],
	defaultValue: string | number,
	extra: Extra = {},
): INodeProperties => ({
	displayName,
	name,
	type: 'options',
	options: values,
	default: defaultValue,
	...extra,
});

export const color = (displayName: string, name: string): INodeProperties => ({
	displayName,
	name,
	type: 'color',
	default: '#000000',
});

/** Multi-select over all records. Resource locators can hold only one value. */
export const multiSelect = (
	displayName: string,
	name: string,
	loadOptionsMethod: string,
	extra: Extra = {},
): INodeProperties => ({
	displayName,
	name,
	type: 'multiOptions',
	description:
		'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
	typeOptions: { loadOptionsMethod },
	default: [],
	...extra,
});

export const required = (property: INodeProperties): INodeProperties => ({
	...property,
	required: true,
});

const ISSUE_URL = {
	placeholder: 'https://linear.app/acme/issue/CE-123/some-issue',
	regex: 'https:\\/\\/linear\\.app\\/[^\\/]+\\/issue\\/([A-Za-z0-9]+-[0-9]+)',
	errorMessage: 'Not a valid Linear issue URL',
};

/**
 * Builds a required ID input. With a search method it is a resource locator that lets
 * the user pick from a searchable list, enter an ID, or (with `url`) paste a URL.
 */
export function locator(
	displayName: string,
	name: string,
	searchListMethod?: string,
	url?: typeof ISSUE_URL,
): INodeProperties {
	const noun = displayName.toLowerCase();
	if (!searchListMethod) {
		return string(`${displayName} ID`, name, { required: true });
	}
	return {
		displayName,
		name,
		type: 'resourceLocator',
		required: true,
		default: { mode: 'list', value: '' },
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: { searchListMethod, searchable: true },
			},
			{ displayName: 'By ID', name: 'id', type: 'string', hint: `Enter the ${noun} ID` },
			...(url
				? [
						{
							displayName: 'By URL',
							name: 'url',
							type: 'string' as const,
							placeholder: url.placeholder,
							validation: [
								{
									type: 'regex' as const,
									// n8n anchors the validation to the whole value, so allow the trailing slug
									properties: { regex: `${url.regex}(?:[/?#].*)?`, errorMessage: url.errorMessage },
								},
							],
							extractValue: { type: 'regex' as const, regex: url.regex },
						},
					]
				: []),
		],
	};
}

// `issue(id:)` resolves identifiers such as CE-123 as well as UUIDs
export const ISSUE = locator('Issue', 'issueId', 'getIssues', ISSUE_URL);
export const RELATED_ISSUE = locator('Related Issue', 'relatedIssueId', 'getIssues', ISSUE_URL);
export const TEAM = locator('Team', 'teamId', 'getTeams');
export const USER = locator('User', 'userId', 'getUsers');
export const ASSIGNEE = locator('Assignee', 'assigneeId', 'getUsers');
export const LEAD = locator('Lead', 'leadId', 'getUsers');
export const PROJECT = locator('Project', 'projectId', 'getProjects');
export const STATE = locator('State', 'stateId', 'getStates');
export const CYCLE = locator('Cycle', 'cycleId', 'getCycles');
export const INITIATIVE = locator('Initiative', 'initiativeId', 'getInitiatives');

export const name = string('Name', 'name');
export const description = text('Description', 'description');
export const targetDate = date('Target Date', 'targetDate');
