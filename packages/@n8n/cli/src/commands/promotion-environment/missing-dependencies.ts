import { Flags } from '@oclif/core';

import type { PromotionDependencyWarning, PromotionMissingDependency } from '../../client';

type Operation = 'Promote' | 'Apply';

const CONFIRM_DESCRIPTIONS: Record<Operation, string> = {
	Promote:
		'Push without missing dependencies. Add them on the destination before publishing affected workflows.',
	Apply:
		'Continue without missing dependencies unless they stop the import. Add them before publishing affected workflows.',
};

const CONFIRMATION_SCOPE =
	'Without --expected-preview-revision, you also confirm dependencies that went missing after your review.';

export function confirmMissingDependenciesFlag(operation: Operation) {
	return {
		confirmMissingDependencies: Flags.boolean({
			description: `${CONFIRM_DESCRIPTIONS[operation]} ${CONFIRMATION_SCOPE}`,
			aliases: ['confirm-missing-dependencies'],
		}),
	};
}

interface Section {
	title: string;
	description?: string;
	entries: Array<PromotionMissingDependency | PromotionDependencyWarning>;
}

interface ListOptions {
	descriptions?: boolean;
}

const CONTROL_CHARACTERS = /[\p{Cc}\u2028\u2029]/gu;

export function escapeControlCharacters(value: string): string {
	return value.replace(CONTROL_CHARACTERS, (character) => {
		const escaped = JSON.stringify(character).slice(1, -1);
		// JSON keeps DEL, the C1 characters and the line separators as they are.
		return escaped === character
			? `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
			: escaped;
	});
}

/** A line cuts a long list, so it names a few workflows and counts the rest. */
const MAX_LISTED_WORKFLOWS = 5;

/** A kind that this version does not know has no title, so the line prints the kind as it is. */
const KINDS: Partial<Record<string, string>> = {
	credential: 'Credential',
	variable: 'Variable',
	workflow: 'Workflow',
	dataTable: 'Data table',
};

/**
 * Only Apply gives a reason. On Promote, the group is the reason.
 * A reason that this version does not know has no text, so the line leaves it out.
 */
const APPLY_REASONS: Partial<Record<PromotionMissingDependency['reason'], string>> = {
	'not-on-branch': 'not on this instance and not on the branch',
	'not-on-instance': 'not on this instance',
	'not-shared': 'this project cannot use it',
	'type-mismatch': 'has another type on this instance',
	'unknown-type': 'its type is not installed on this instance',
	'incompatible-usage-scope': 'this project cannot use an instance credential',
	archived: 'archived on this instance',
	'caller-policy': 'its caller policy refuses the workflow',
};

/**
 * With `target-selected`, the Apply itself can archive or delete the workflow. These reasons then
 * tell what the Apply does, because the workflow is not in that state yet. Each other reason keeps
 * its text.
 */
const APPLY_REASONS_OF_SELECTED_TARGET: Partial<
	Record<PromotionMissingDependency['reason'], string>
> = {
	archived: 'archived by this Apply',
	'not-on-instance': 'deleted by this Apply',
};

/**
 * An entry of a project Apply preview can depend on the selection. The preview has no selection,
 * so the line states the condition. The id of the workflow of the entry follows the text.
 */
const APPLY_CONDITIONS: Record<NonNullable<PromotionMissingDependency['condition']>, string> = {
	'target-selected': 'only when the Apply includes',
	'target-not-selected': 'only when the Apply does not include',
};

/**
 * The lists of a Promote, with the groups and the titles of the UI. Empty when nothing is missing.
 * A server that does not know the lists does not send them, so each list defaults to empty.
 */
export function promoteDependencyLines(
	missingDependencies: PromotionMissingDependency[] = [],
	warnings: PromotionDependencyWarning[] = [],
	options: ListOptions = {},
): string[] {
	const personal = inGroup(missingDependencies, 'personal');
	const groups: Section[] = [
		{
			title: 'In another project',
			description:
				'This promotion excludes these dependencies. They belong to other projects you can access.',
			entries: inGroup(missingDependencies, 'other-project'),
		},
		outsideAccessSection(missingDependencies, 'You do not have access to these dependencies.'),
		{
			title: 'Cannot be promoted',
			// The user cannot move a dependency that is in the personal project of another user.
			description: personal.some(({ accessible }) => !accessible)
				? 'Ask someone with access to move these dependencies from a personal project to a team project.'
				: 'Move these dependencies to a team project or ask the owner to move them.',
			entries: personal,
		},
	];
	return sectionLines('Promote', missingDependencies, groups, warningsSection(warnings), options);
}

/** The lists of an Apply, with the groups and the titles of the UI. Empty when nothing is missing. */
export function applyDependencyLines(
	missingDependencies: PromotionMissingDependency[] = [],
	options: ListOptions = {},
): string[] {
	const groups: Section[] = [
		{
			title: 'Needs your action',
			description: 'Resolve any dependency marked "stops the Apply" before continuing.',
			entries: inGroup(missingDependencies, 'needs-action'),
		},
		outsideAccessSection(
			missingDependencies,
			'These dependencies are missing from the branch or belong to a project you cannot access.',
		),
	];
	return sectionLines('Apply', missingDependencies, groups, undefined, options);
}

/** How many entries stop the Apply, of those that only someone with more access can resolve. */
export function countBlockingOutsideAccess(
	missingDependencies: PromotionMissingDependency[] = [],
): number {
	return inGroup(missingDependencies, 'outside-access').filter(({ blocking }) => blocking).length;
}

export function countByBlocking(missingDependencies: PromotionMissingDependency[] = []) {
	const blocking = missingDependencies.filter((dependency) => dependency.blocking).length;
	return { blocking, confirmable: missingDependencies.length - blocking };
}

function inGroup(
	missingDependencies: PromotionMissingDependency[],
	group: PromotionMissingDependency['group'],
): PromotionMissingDependency[] {
	return missingDependencies.filter((dependency) => dependency.group === group);
}

function outsideAccessSection(
	missingDependencies: PromotionMissingDependency[],
	description: string,
): Section {
	return {
		title: 'Outside your access',
		description,
		entries: inGroup(missingDependencies, 'outside-access'),
	};
}

function warningsSection(warnings: PromotionDependencyWarning[]): Section {
	return {
		title: 'Warnings',
		description: 'The source instance lacks these resources or you cannot access them.',
		entries: warnings,
	};
}

/**
 * One block for each section that has entries, with an empty line between two blocks.
 * A newer server can send a group that this version does not know. The output must show every
 * entry, so the entries that are in no section go in a last block.
 */
function sectionLines(
	operation: Operation,
	missingDependencies: PromotionMissingDependency[],
	groups: Section[],
	warnings: Section | undefined,
	{ descriptions = true }: ListOptions,
): string[] {
	const sections = [
		...(descriptions ? groups : groups.map((group) => ({ ...group, description: undefined }))),
		...(warnings ? [warnings] : []),
	];
	const listed = new Set(sections.flatMap(({ entries }) => entries));
	const other = missingDependencies.filter((dependency) => !listed.has(dependency));
	return [...sections, { title: 'Other', entries: other }]
		.filter(({ entries }) => entries.length > 0)
		.flatMap(({ title, description, entries }, index) => [
			...(index > 0 ? [''] : []),
			`${title} (${entries.length})`,
			...(description ? [description] : []),
			...entries.map((entry) => entryLine(entry, operation)),
		]);
}

/**
 * A line names the project of a dependency only when the entry has one. The server sends it only
 * for the group "In another project", where the user can access that project. A line never names
 * the project of a consumer.
 */
function entryLine(
	entry: PromotionMissingDependency | PromotionDependencyWarning,
	operation: Operation,
): string {
	const credentialType =
		'credentialType' in entry && entry.credentialType
			? ` (${escapeControlCharacters(entry.credentialType)})`
			: '';
	const dependency = operation === 'Apply' && 'reason' in entry ? entry : undefined;
	const condition = dependency?.condition ? APPLY_CONDITIONS[dependency.condition] : undefined;
	// The condition names the workflow by its id, so the line shows that id next to the name.
	const entryId = entry.id ? escapeControlCharacters(entry.id) : undefined;
	const id = condition && entryId ? ` (id ${entryId})` : '';
	const workflowNames = entry.consumers.flatMap(({ workflows }) =>
		workflows.map(({ name }) => escapeControlCharacters(name)),
	);
	const facts = [
		'project' in entry && entry.project
			? `in project "${escapeControlCharacters(entry.project.name)}"`
			: undefined,
		dependency ? applyReason(dependency) : undefined,
		// Nothing stops a Promote, and nothing stops on a warning.
		dependency?.blocking ? 'stops the Apply' : undefined,
		`used by ${listNames(workflowNames)}`,
		condition ? `${condition} ${entryId ?? 'this workflow'}` : undefined,
	].filter((fact) => fact !== undefined);
	const kind = KINDS[entry.kind] ?? escapeControlCharacters(entry.kind);

	return `  ${kind} "${escapeControlCharacters(entry.name)}"${id}${credentialType}: ${facts.join('; ')}`;
}

function applyReason({ kind, reason, condition }: PromotionMissingDependency): string | undefined {
	// The table can exist in another project of this instance, where the workflow cannot use it.
	if (kind === 'dataTable' && reason === 'not-on-branch') {
		return 'not in this project and not on the branch';
	}
	const ofSelectedTarget =
		condition === 'target-selected' ? APPLY_REASONS_OF_SELECTED_TARGET[reason] : undefined;
	return ofSelectedTarget ?? APPLY_REASONS[reason];
}

function listNames(names: string[]): string {
	const listed = names.slice(0, MAX_LISTED_WORKFLOWS).join(', ');
	const more = names.length - MAX_LISTED_WORKFLOWS;
	return more > 0 ? `${listed} (+${more} more)` : listed;
}
