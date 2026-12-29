/**
 * Prompts put aside with Ctrl+S, newest first, shared by every chat (#420). IndexedDB
 * keeps them, since their images outgrow localStorage.
 */
import { appState } from '../lib/stores.svelte';

export interface Attached {
  url: string;
  name: string;
}
export interface Stashed {
  id: number;
  text: string;
  images: Attached[];
}

export const stash = $state<{ list: Stashed[] }>({ list: [] });

const settled = <T,>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const opening = indexedDB.open('atc', 1);
opening.onupgradeneeded = () => opening.result.createObjectStore('stash', { keyPath: 'id' });
const db = settled(opening);
const table = async (mode: IDBTransactionMode) => (await db).transaction('stash', mode).objectStore('stash');

/** Ids taken out of the stash while it was still loading. */
const gone = new Set<number>();
table('readonly')
  .then((t) => settled(t.getAll() as IDBRequest<Stashed[]>))
  .then((old) => {
    const have = new Set(stash.list.map((s) => s.id));
    stash.list = [...stash.list, ...old.filter((s) => !have.has(s.id) && !gone.has(s.id))].sort((a, b) => b.id - a.id);
  })
  .catch((e) => console.warn('stash:', e));

const failed = (e: unknown) => void (appState.error = `Stashed prompts will be lost when ATC closes: ${e instanceof Error ? e.message : e}`);

export function putAside(text: string, images: Attached[]) {
  const item: Stashed = { id: Math.max(Date.now(), (stash.list[0]?.id ?? 0) + 1), text, images: $state.snapshot(images) };
  stash.list = [item, ...stash.list];
  table('readwrite').then((t) => settled(t.put(item))).catch(failed);
}

/** Out of the stash, to go back in the box or to be deleted. */
export function takeOut(id: number): Stashed | undefined {
  const item = stash.list.find((s) => s.id === id);
  if (!item) return;
  gone.add(id);
  stash.list = stash.list.filter((s) => s.id !== id);
  table('readwrite').then((t) => settled(t.delete(id))).catch((e) => console.warn('stash:', e));
  return $state.snapshot(item);
}
