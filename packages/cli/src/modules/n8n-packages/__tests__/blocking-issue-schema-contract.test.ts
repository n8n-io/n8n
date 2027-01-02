import type { ImportBlockingIssue } from '@n8n/api-types';

import type { BlockingIssue } from '../n8n-packages.types';

// Some issue types are intersections. Without this, the exact comparison below rejects them.
type Flat<T> = { [Key in keyof T]: T[Key] };

type IssuesByType<Issue extends { type: string }> = {
	[Kind in Issue['type']]: Flat<Extract<Issue, { type: Kind }>>;
};

it('keeps each import issue compatible with the public API', () => {
	// `.branded` does not see differences inside lists of objects.
	expectTypeOf<IssuesByType<BlockingIssue>>().toEqualTypeOf<IssuesByType<ImportBlockingIssue>>();
});
