import axios from 'axios';

import { getNodeTypes } from '../nodeTypes';

vi.mock('axios');

describe('getNodeTypes()', () => {
	beforeEach(() => {
		vi.mocked(axios.get).mockResolvedValue({ data: [] });
	});

	it.each([
		['the English file without a locale', undefined, 'http://localhost/types/nodes.json'],
		['the file of a locale', 'pt-BR', 'http://localhost/types/nodes.pt-BR.json'],
	])('requests %s', async (_case, locale, url) => {
		await getNodeTypes('http://localhost/', locale);

		expect(axios.get).toHaveBeenCalledWith(url, { withCredentials: true });
	});
});
