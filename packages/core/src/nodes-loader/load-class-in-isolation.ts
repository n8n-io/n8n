import { inTest } from '@n8n/backend-common';
import { createContext, Script } from 'vm';

type ClassLoader = (load: NodeJS.Require, filePath: string, className: string) => unknown;

// The path and class name are passed as arguments, never as part of the script source
const loadClass = new Script(
	'(load, filePath, className) => new (load(filePath)[className])()',
).runInContext(createContext({})) as ClassLoader;

export const loadClassInIsolation = <T>(filePath: string, className: string) => {
	if (process.platform === 'win32') {
		filePath = filePath.replace(/\\/g, '/');
	}

	// Note: Skip the isolation because it breaks nock mocks in tests
	if (inTest) {
		// eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
		return new (require(filePath)[className])() as T;
	} else {
		return loadClass(require, filePath, className) as T;
	}
};
