import { join } from 'node:path';

import { createAiGym } from '../../index';
import { describeConformance, readGolden } from './conformance-suite';
import { NOTES_CONFORMANCE, notesProvider } from './fixture/notes';

describeConformance('notes fixture', {
	conformance: NOTES_CONFORMANCE,
	golden: readGolden(join(__dirname, 'fixture', 'golden.json')),
	createGym: async () => await createAiGym({ providers: [notesProvider] }),
});
