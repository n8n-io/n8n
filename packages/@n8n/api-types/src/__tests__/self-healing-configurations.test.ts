import {
	GetExecutionSelfHealingStatusDto,
	GetWorkflowSelfHealingStatusDto,
	SELF_HEALING_STATUS_BATCH_LIMIT,
	SaveSelfHealingConfigurationDto,
	UpdateSelfHealingConfigurationDto,
} from '../self-healing-configurations';

const input = {
	scope: 'all',
	workflowIds: [],
	reviewerIds: ['c56a4180-65aa-42ec-a945-5fd21dec0538'],
	includeAllProjectMembers: false,
	includeSubWorkflows: false,
};

it.each([undefined, false, true])('omits enabled=%s from configuration edits', (enabled) => {
	expect(UpdateSelfHealingConfigurationDto.parse({ ...input, enabled })).toEqual(input);
});

it('defaults new configurations to paused and preserves explicit enablement', () => {
	expect(SaveSelfHealingConfigurationDto.parse(input)).toEqual({ ...input, enabled: false });
	expect(SaveSelfHealingConfigurationDto.parse({ ...input, enabled: true })).toEqual({
		...input,
		enabled: true,
	});
});

it.each([SaveSelfHealingConfigurationDto, UpdateSelfHealingConfigurationDto])(
	'defaults omitted selections to individual reviewers only',
	(dto) => {
		expect(
			dto.parse({ scope: 'all', reviewerIds: ['c56a4180-65aa-42ec-a945-5fd21dec0538'] }),
		).toMatchObject({
			workflowIds: [],
			includeAllProjectMembers: false,
			includeSubWorkflows: false,
		});
		expect(dto.parse({ scope: 'all', includeAllProjectMembers: true })).toMatchObject({
			reviewerIds: [],
			includeAllProjectMembers: true,
		});
	},
);

it.each([SaveSelfHealingConfigurationDto, UpdateSelfHealingConfigurationDto])(
	'rejects invalid reviewer selections',
	(dto) => {
		expect(dto.safeParse({ ...input, reviewerIds: ['not-a-user'] }).success).toBe(false);
		expect(dto.safeParse({ ...input, includeAllProjectMembers: 'yes' }).success).toBe(false);
	},
);

it.each([SaveSelfHealingConfigurationDto, UpdateSelfHealingConfigurationDto])(
	'accepts only a boolean sub-workflow inclusion',
	(dto) => {
		expect(dto.parse({ ...input, includeSubWorkflows: true })).toMatchObject({
			includeSubWorkflows: true,
		});
		expect(dto.safeParse({ ...input, includeSubWorkflows: 'yes' }).success).toBe(false);
	},
);

describe('batch status DTOs', () => {
	const cases = [
		{ dto: GetWorkflowSelfHealingStatusDto, field: 'workflowIds' },
		{ dto: GetExecutionSelfHealingStatusDto, field: 'executionIds' },
	] as const;

	it.each(cases)('accepts one ID and the batch limit of $field', ({ dto, field }) => {
		expect(dto.parse({ [field]: ['id-0'] })).toEqual({ [field]: ['id-0'] });
		const ids = Array.from({ length: SELF_HEALING_STATUS_BATCH_LIMIT }, (_, i) => `id-${i}`);
		expect(dto.parse({ [field]: ids })).toEqual({ [field]: ids });
	});

	it.each(cases)('rejects empty, oversized, or invalid $field lists', ({ dto, field }) => {
		const tooMany = Array.from(
			{ length: SELF_HEALING_STATUS_BATCH_LIMIT + 1 },
			(_, i) => `id-${i}`,
		);
		expect(dto.safeParse({ [field]: [] }).success).toBe(false);
		expect(dto.safeParse({ [field]: tooMany }).success).toBe(false);
		expect(dto.safeParse({ [field]: [''] }).success).toBe(false);
		expect(dto.safeParse({ [field]: ['a'.repeat(37)] }).success).toBe(false);
	});
});
