// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
import { McpDiscoveryVisitRequestDto, McpDiscoveryVisitV2RequestDto } from '../mcp-discovery.dto';
// EOF Experiment cleanup

// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
describe('McpDiscoveryVisitRequestDto', () => {
	it.each([true, false, undefined])('accepts a Claude choice of %s', (pickedClaude) => {
		expect(McpDiscoveryVisitRequestDto.safeParse({ pickedClaude }).success).toBe(true);
	});

	it.each(['true', 'false', null, 1, ['Claude']])(
		'rejects an invalid choice: %s',
		(pickedClaude) => {
			expect(McpDiscoveryVisitRequestDto.safeParse({ pickedClaude }).success).toBe(false);
		},
	);

	it.each([true, false, undefined])('accepts a trial status of %s', (isTrial) => {
		expect(McpDiscoveryVisitRequestDto.safeParse({ isTrial }).success).toBe(true);
	});

	it.each(['true', 'false', null, 1, {}])('rejects an invalid trial status: %s', (isTrial) => {
		expect(McpDiscoveryVisitRequestDto.safeParse({ isTrial }).success).toBe(false);
	});

	it('does not accept role or assignment values from the client', () => {
		expect(
			McpDiscoveryVisitRequestDto.parse({
				pickedClaude: true,
				role: 'global:owner',
				assignment: { variant: 'variant' },
			}),
		).toEqual({ pickedClaude: true });
	});
});
// EOF Experiment cleanup

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
describe('McpDiscoveryVisitV2RequestDto', () => {
	it('accepts only the optional trial status and ignores client claims about connections', () => {
		expect(McpDiscoveryVisitV2RequestDto.parse({})).toEqual({});
		expect(
			McpDiscoveryVisitV2RequestDto.parse({
				isTrial: false,
				pickedClaude: true,
				canUsePrompt: true,
				hasConnectedClient: true,
				userId: 'other',
			}),
		).toEqual({ isTrial: false });
		expect(McpDiscoveryVisitV2RequestDto.safeParse({ isTrial: 'false' }).success).toBe(false);
	});
});
// EOF Experiment cleanup
