import { get, push, ref, set, update } from 'firebase/database';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetMemoryDatabase } from '../src/demo/memory-db';
import { db } from '../src/firebase';

describe('in-memory Realtime Database stand-in', () => {
  beforeEach(() => resetMemoryDatabase());

  it('reads back what was written, at any depth', async () => {
    await set(ref(db, 'a/b/c'), { x: 1 });
    expect((await get(ref(db, 'a/b/c/x'))).val()).toBe(1);
    expect((await get(ref(db, 'a'))).val()).toEqual({ b: { c: { x: 1 } } });
  });

  it('reports missing paths the way Firebase does', async () => {
    const snap = await get(ref(db, 'nothing/here'));
    expect(snap.exists()).toBe(false);
    expect(snap.val()).toBeNull();
  });

  it('merges multi-path updates without touching siblings', async () => {
    await set(ref(db, 'index'), { s1: { n: 1 } });
    await update(ref(db, 'index'), { s2: { n: 2 } });
    expect((await get(ref(db, 'index'))).val()).toEqual({ s1: { n: 1 }, s2: { n: 2 } });
  });

  it('removes a node when null is written', async () => {
    await set(ref(db, 'tmp'), { a: 1 });
    await set(ref(db, 'tmp'), null);
    expect((await get(ref(db, 'tmp'))).exists()).toBe(false);
  });

  it('gives pushed children unique, time-ordered keys', async () => {
    const keys: string[] = [];
    for (let i = 0; i < 50; i++) keys.push((await push(ref(db, 'list'), { i })).key!);
    expect(new Set(keys).size).toBe(50);
    expect([...keys].sort()).toEqual(keys);
    expect(Object.keys((await get(ref(db, 'list'))).val())).toHaveLength(50);
  });

  it('returns copies, so callers cannot mutate stored data', async () => {
    await set(ref(db, 'obj'), { n: 1 });
    const v = (await get(ref(db, 'obj'))).val();
    v.n = 99;
    expect((await get(ref(db, 'obj'))).val().n).toBe(1);
  });
});
