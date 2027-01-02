import { serializedProjectSchema } from '../../packages/project.schema';
import {
	promotionApplyCheckSchema,
	promotionBindingConflictSchema,
	promotionDependencyWarningSchema,
	promotionMissingDependencySchema,
} from '../promotion-apply-check.dto';

const consumers = [
	{ project: { id: 'project1', name: 'Orders' }, workflows: [{ id: 'workflow1', name: 'Sync' }] },
];

describe('promotionMissingDependencySchema', () => {
	const credential = {
		kind: 'credential',
		id: 'credential1',
		name: 'CRM key',
		credentialType: 'httpHeaderAuth',
		group: 'other-project',
		reason: 'not-on-branch',
		accessible: true,
		blocking: false,
		consumers,
	};

	it.each([
		['kind', 'folder'],
		['group', 'shared'],
		['reason', 'deleted'],
	])('rejects an unknown %s', (field, value) => {
		expect(
			promotionMissingDependencySchema.safeParse({ ...credential, [field]: value }).success,
		).toBe(false);
	});

	it.each(['name', 'group', 'reason', 'accessible', 'blocking', 'consumers'])(
		'requires %s',
		(field) => {
			const { [field]: _omitted, ...entry } = credential as Record<string, unknown>;

			expect(promotionMissingDependencySchema.safeParse(entry).success).toBe(false);
		},
	);

	it.each([
		['variable', { kind: 'variable', id: undefined, credentialType: undefined }],
		['workflow', { kind: 'workflow', credentialType: undefined }],
	])('requires a workflow that uses a %s dependency', (_kind, overrides) => {
		expect(
			promotionMissingDependencySchema.safeParse({ ...credential, ...overrides, consumers: [] })
				.success,
		).toBe(false);
	});

	it('accepts a credential that no workflow uses', () => {
		const selected = { ...credential, consumers: [] };

		expect(promotionMissingDependencySchema.parse(selected)).toEqual(selected);
	});

	it.each([
		['an id', { name: 'Billing' }],
		['a name', { id: 'project2' }],
	])('rejects a project without %s', (_case, project) => {
		expect(promotionMissingDependencySchema.safeParse({ ...credential, project }).success).toBe(
			false,
		);
	});

	it('removes other fields of the project', () => {
		const project = { id: 'project2', name: 'Billing' };
		const withType = { ...credential, project: { ...project, type: 'team' } };

		expect(promotionMissingDependencySchema.parse(withType)).toEqual({ ...credential, project });
	});

	it('removes a field that names the owner project', () => {
		const withOwner = { ...credential, ownerProject: { id: 'project2', name: 'Billing' } };

		expect(promotionMissingDependencySchema.parse(withOwner)).toEqual(credential);
	});

	describe('condition', () => {
		const workflow = {
			kind: 'workflow',
			id: 'workflow2',
			name: 'Notify',
			group: 'needs-action',
			reason: 'not-on-instance',
			accessible: true,
			blocking: false,
			consumers,
		};

		it('preserves both selection conditions and an unconditional dependency', () => {
			const entries = [
				workflow,
				{ ...workflow, condition: 'target-selected' },
				{ ...workflow, condition: 'target-not-selected' },
				{ ...workflow, group: 'outside-access', reason: 'not-on-branch', accessible: false },
			];
			expect(entries.map((entry) => promotionMissingDependencySchema.parse(entry))).toStrictEqual(
				entries,
			);
		});

		it.each(['selected', '', null, true])('rejects the condition %j', (condition) => {
			expect(promotionMissingDependencySchema.safeParse({ ...workflow, condition }).success).toBe(
				false,
			);
		});
	});
});

describe('promotionDependencyWarningSchema', () => {
	const warning = {
		kind: 'workflow',
		code: 'missing-on-source',
		id: 'workflow2',
		name: 'Notify',
		consumers,
	};

	it('accepts workflow warnings with an ID and variable warnings without one', () => {
		const { id: _id, ...variable } = { ...warning, kind: 'variable', name: 'region' };

		expect(promotionDependencyWarningSchema.parse(warning)).toEqual(warning);
		expect(promotionDependencyWarningSchema.parse(variable)).toEqual(variable);
	});

	it.each([
		['kind', 'tag'],
		['code', 'variable-shadowed'],
	])('rejects an unknown %s', (field, value) => {
		expect(promotionDependencyWarningSchema.safeParse({ ...warning, [field]: value }).success).toBe(
			false,
		);
	});
});

describe('promotionApplyCheckSchema', () => {
	const check = {
		missingProjects: [],
		missingBindings: [],
		accessRequirements: [],
		conflicts: [],
		warnings: [],
		missingDependencies: [],
	};
	const outsideAccess = {
		kind: 'credential',
		id: 'credential1',
		name: 'CRM key',
		credentialType: 'httpHeaderAuth',
		group: 'outside-access',
		reason: 'not-on-instance',
		accessible: false,
		blocking: true,
		consumers,
	};

	it('keeps the icon color from the package when reporting a missing project', () => {
		const project = {
			id: 'project1',
			name: 'Orders',
			icon: { type: 'icon', value: 'folder', color: 'primary' },
		};
		const missingProjects = [serializedProjectSchema.parse(project)];

		const result = promotionApplyCheckSchema.parse({ ...check, missingProjects });

		expect(result.missingProjects).toEqual([project]);
	});

	it('preserves the reasons the caller must act on and variables without IDs', () => {
		const missingDependencies = [
			outsideAccess,
			{
				kind: 'variable',
				name: 'region',
				group: 'needs-action',
				reason: 'not-on-instance',
				accessible: true,
				blocking: true,
				consumers,
			},
			...['archived', 'caller-policy', 'not-shared', 'type-mismatch'].map((reason) => ({
				...outsideAccess,
				group: 'needs-action',
				accessible: true,
				reason,
			})),
		];
		const result = promotionApplyCheckSchema.parse({ ...check, missingDependencies });
		expect(result.missingDependencies).toEqual(missingDependencies);
	});

	it('requires the list of missing dependencies', () => {
		const { missingDependencies: _omitted, ...withoutList } = check;

		expect(promotionApplyCheckSchema.safeParse(withoutList).success).toBe(false);
	});

	it('rejects an entry of the list that is not a missing dependency', () => {
		const { group: _omitted, ...withoutGroup } = outsideAccess;

		expect(
			promotionApplyCheckSchema.safeParse({ ...check, missingDependencies: [withoutGroup] })
				.success,
		).toBe(false);
	});
});

describe('promotionBindingConflictSchema', () => {
	const credentialConflict = {
		kind: 'credential',
		sourceId: 'credential1',
		name: 'CRM key',
		expectedTypes: ['httpHeaderAuth'],
		referenceFiles: ['workflow.json'],
		consumers,
	};

	it('accepts an unknown type as a conflict but treats a missing owner as a missing dependency', () => {
		const conflict = { ...credentialConflict, code: 'unknown-type' };
		expect(promotionBindingConflictSchema.parse(conflict)).toEqual(conflict);

		expect(
			promotionBindingConflictSchema.safeParse({ ...credentialConflict, code: 'unknown-owner' })
				.success,
		).toBe(false);
	});
});
