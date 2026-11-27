# Mocking

If most dependencies of one test are mocks, the test is at the wrong seam. Test
a larger unit with real parts, or split the code.

## Assert the effect, not the call

```ts
// BAD: proves that the mock was used
await service.update(id, data);
expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ id }));

// GOOD: proves what the caller gets
repo.save.mockImplementation(async (entity) => entity);
const result = await service.update(id, { name: 'New' });
expect(result.name).toBe('New');
```

## The call is the behavior

```ts
await service.activate(id);
expect(eventService.emit).toHaveBeenCalledWith('workflow-activated', { workflowId: id });
```

Other code listens for this event, so the call is the observable result.

## Rules

- Stub a return value to reach a branch. Do not also assert that the stub was
  called.
- If many tests stub the same dependency in the same way, write one in-memory
  fake and use it.
- Clock: `vi.useFakeTimers()` and `vi.setSystemTime(...)`. Call
  `vi.useRealTimers()` in `afterEach`.
- Randomness and ids: inject them, or mock the one source.
- `vi.mock` is hoisted. To share a value with its factory, use `vi.hoisted`.
