import assert from 'node:assert/strict';
import { test } from 'node:test';

import { typecheckShards } from './typecheck-shards.mjs';

const editor = {
	task: 'typecheck',
	package: 'n8n-editor-ui',
	directory: 'packages/frontend/editor-ui',
};
const chat = { task: 'typecheck', package: '@n8n/chat', directory: 'packages/frontend/@n8n/chat' };
const roles = {
	task: 'typecheck',
	package: '@n8n/frontend-module-roles',
	directory: 'packages/modules/roles/frontend',
};

test('start the editor alone and check shared packages after it', () => {
	assert.deepEqual(typecheckShards([chat, roles, editor, { ...chat, task: 'build' }]), [
		{ name: 'Typecheck (1/2)', filters: '--filter=@n8n/frontend-module-roles' },
		{
			name: 'Typecheck (2/2)',
			filters: '--filter=n8n-editor-ui',
			afterEditor: '--filter=@n8n/chat',
		},
	]);
});

test('use a single check when only the editor build is a dependency', () => {
	assert.deepEqual(typecheckShards([chat, { ...editor, task: 'build' }]), [
		{ name: 'Typecheck', filters: '--filter=@n8n/chat' },
	]);
});

test('use one runner on an editor cache hit and still run the editor alone if the entry expires', () => {
	assert.deepEqual(typecheckShards([chat, { ...editor, cache: { status: 'HIT' } }, roles]), [
		{
			name: 'Typecheck',
			filters: '--filter=n8n-editor-ui',
			afterEditor: '--filter=@n8n/chat --filter=@n8n/frontend-module-roles',
		},
	]);
});

test('avoid a second runner when only the editor shard has uncached checks', () => {
	assert.deepEqual(typecheckShards([editor, { ...roles, cache: { status: 'HIT' } }]), [
		{
			name: 'Typecheck',
			filters: '--filter=n8n-editor-ui',
			afterEditor: '--filter=@n8n/frontend-module-roles',
		},
	]);
});

test('split affected frontend modules without moving a backend module or losing the odd one', () => {
	const apps = {
		task: 'typecheck',
		package: '@n8n/apps',
		directory: 'packages/modules/apps/frontend',
	};
	const backend = {
		task: 'typecheck',
		package: '@n8n/db',
		directory: 'packages/modules/apps/backend',
	};
	const inbox = {
		task: 'typecheck',
		package: '@n8n/inbox',
		directory: 'packages/modules/inbox/frontend',
	};
	assert.deepEqual(typecheckShards([editor, apps, backend, inbox, roles]), [
		{
			name: 'Typecheck (1/2)',
			filters: '--filter=@n8n/apps --filter=@n8n/db --filter=@n8n/frontend-module-roles',
		},
		{
			name: 'Typecheck (2/2)',
			filters: '--filter=n8n-editor-ui',
			afterEditor: '--filter=@n8n/inbox',
		},
	]);
});

test('omit an empty shard and never run an unfiltered second check', () => {
	assert.deepEqual(typecheckShards([editor]), [
		{ name: 'Typecheck', filters: '--filter=n8n-editor-ui' },
	]);
});

test('produce a successful no-op job when Turbo selects no runnable checks', () => {
	assert.deepEqual(typecheckShards([{ ...chat, command: '<NONEXISTENT>' }]), [
		{ name: 'Typecheck (No affected packages)' },
	]);
});
