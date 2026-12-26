import { APP_Z_INDEXES } from './z-indexes';

describe('APP_Z_INDEXES', () => {
	it('puts the micro survey card above modals, so a modal never hides it, and below toasts', () => {
		expect(APP_Z_INDEXES.MICRO_SURVEY).toBeGreaterThan(APP_Z_INDEXES.MODALS);
		expect(APP_Z_INDEXES.MICRO_SURVEY).toBeLessThan(APP_Z_INDEXES.TOASTS);
	});
});
