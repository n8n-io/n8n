import { readFileSync } from 'node:fs';
import path from 'node:path';

import { APP_FAVICON } from '../app-favicon';

describe('APP_FAVICON', () => {
	it('is the same icon as the editor favicon', () => {
		const editorFavicon = readFileSync(
			path.resolve(__dirname, '../../../../../../frontend/editor-ui/public/favicon.ico'),
		);

		expect(APP_FAVICON.body.equals(editorFavicon)).toBe(true);
	});
});
