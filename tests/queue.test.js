import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialQueue } from '../src/queue.js';

test('serial queue executes jobs in order and resolves callers', async () => {
    const queue = new SerialQueue();
    const order = [];
    const first = queue.enqueue(async () => { await new Promise(r => setTimeout(r, 5)); order.push(1); return 'a'; });
    const second = queue.enqueue(async () => { order.push(2); return 'b'; });
    assert.deepEqual(await Promise.all([first, second]), ['a', 'b']);
    assert.deepEqual(order, [1, 2]);
});

test('serial queue coalesces duplicate pending jobs by key', async () => {
    const queue = new SerialQueue();
    let calls = 0;
    const task = async () => { calls++; return 42; };
    const [a, b] = await Promise.all([queue.enqueue(task, { key: 'same' }), queue.enqueue(task, { key: 'same' })]);
    assert.equal(a, 42);
    assert.equal(b, 42);
    assert.equal(calls, 1);
});

test('serial queue propagates failures and continues processing', async () => {
    const queue = new SerialQueue();
    await assert.rejects(queue.enqueue(async () => { throw new Error('expected'); }), /expected/);
    assert.equal(await queue.enqueue(async () => 'continued'), 'continued');
});
