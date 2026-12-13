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
		{ name: 'Main', filters: '--filter=@n8n/frontend-module-roles' },
		{ name: 'Editor', filters: '--filter=n8n-editor-ui', shared: '--filter=@n8n/chat' },
	]);
});

test('keep shared checks on Main when only the editor build is a dependency', () => {
	assert.deepEqual(typecheckShards([chat, { ...editor, task: 'build' }]), [
		{ name: 'Main', filters: '--filter=@n8n/chat' },
	]);
});

test('omit an empty Main shard and never run an unfiltered second check', () => {
	assert.deepEqual(typecheckShards([editor]), [
		{ name: 'Editor', filters: '--filter=n8n-editor-ui' },
	]);
});

test('produce a successful no-op job when Turbo selects no runnable checks', () => {
	assert.deepEqual(typecheckShards([{ ...chat, command: '<NONEXISTENT>' }]), [
		{ name: 'No affected packages' },
	]);
});
