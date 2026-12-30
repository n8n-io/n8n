import {
	AgentChatMessageDto,
	GenerateAuditPublicDto,
	InviteUsersRequestDto,
	Z,
} from '@n8n/api-types';
import { z } from 'zod';

import { parseRequestInput } from '../parse-request-input';

describe('parseRequestInput', () => {
	class ItemsDto extends Z.class({
		items: z.array(z.object({ tags: z.array(z.object({ id: z.string() })) })),
	}) {}

	it('returns the parsed data for valid input', () => {
		const input = { items: [{ tags: [{ id: 'a' }] }] };

		expect(parseRequestInput(ItemsDto, input)).toEqual({ success: true, data: input });
	});

	it('stops at the first issue of a large invalid body', () => {
		const input = {
			items: Array.from({ length: 200 }, () => ({ tags: Array.from({ length: 500 }, () => ({})) })),
		};

		const result = parseRequestInput(ItemsDto, input);

		expect(result.success).toBe(false);
		expect(result.error?.issues).toHaveLength(1);
		expect(result.error?.issues[0]).toEqual(ItemsDto.safeParse(input).error?.issues[0]);
	});

	describe('DTOs that override safeParse', () => {
		it('runs the refinements of the DTO', () => {
			const result = parseRequestInput(AgentChatMessageDto, { message: ' ' });

			expect(result.success).toBe(false);
			expect(result.error?.issues[0]?.message).toBe(
				'Message text or at least one attachment is required',
			);
		});

		it('keeps the input normalization of the DTO', () => {
			expect(parseRequestInput(GenerateAuditPublicDto, null).success).toBe(true);
		});

		it('parses a DTO that has no static schema', () => {
			expect(parseRequestInput(InviteUsersRequestDto, [{ email: 'a@b.com' }]).success).toBe(true);
		});
	});
});
