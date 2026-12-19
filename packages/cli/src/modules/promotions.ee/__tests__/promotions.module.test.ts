import { PromotionsModule } from '../promotions.module';

describe('PromotionsModule', () => {
	it.each([
		['true', true],
		['false', false],
		[undefined, false],
	])(
		'reports projectEnvironmentsAvailable from the environment variable (%s)',
		async (value, expected) => {
			vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', value);

			const settings = await new PromotionsModule().settings();

			expect(settings).toEqual({ projectEnvironmentsAvailable: expected });
		},
	);
});
