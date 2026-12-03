import { emptyAccountWorld } from '../sim-runner';

describe('emptyAccountWorld', () => {
	it('keeps the user and the time zone of the case, and no record', () => {
		const world = {
			world_version: 1,
			timezone: 'Europe/Berlin',
			persona: { ref: 'person:me', name: 'Mia Ops', email: 'mia@acme.test' },
			people: [{ ref: 'person:jo', name: 'Jo Park' }],
			entities: [{ ref: 'channel:general', kind: 'channel', name: 'general' }],
		};

		expect(emptyAccountWorld([undefined, world])).toEqual({
			world_version: 1,
			timezone: 'Europe/Berlin',
			persona: world.persona,
		});
	});

	it('gives nothing when the case has no user, so the seed uses its default one', () => {
		expect(emptyAccountWorld([])).toBeUndefined();
		expect(emptyAccountWorld([{ world_version: 1 }])).toBeUndefined();
	});
});
