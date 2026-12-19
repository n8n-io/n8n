import { readFileSync } from 'node:fs';
import path from 'node:path';

import { etagOf, type AppBundleFile } from './app-bundle-cache';

const body = readFileSync(path.resolve(__dirname, '../../assets/favicon.ico'));

export const APP_FAVICON: AppBundleFile = {
	body,
	contentType: 'image/x-icon',
	etag: etagOf(body),
};
