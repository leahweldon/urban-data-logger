// In-memory stand-in for the parts of `firebase/database` the app uses:
// getDatabase, ref, get, set, update, push and serverTimestamp.
//
// Demo builds alias `firebase/database` to this module (see vite.config.ts),
// so the Logger, the analysis engine and the Dashboard run unchanged against a
// tree that lives only in the browser tab. Nothing is sent anywhere.

type Tree = Record<string, unknown>;

export interface Database {
  readonly kind: 'memory';
}

export interface DatabaseReference {
  readonly path: string;
  readonly key: string | null;
}

export interface DataSnapshot {
  readonly key: string | null;
  exists(): boolean;
  val(): any;
}

const root: Tree = {};
const database: Database = { kind: 'memory' };

function segments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'object' && Object.keys(value as object).length === 0)
  );
}

function read(path: string): unknown {
  let node: unknown = root;
  for (const part of segments(path)) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Tree)[part];
  }
  return node;
}

function write(path: string, value: unknown): void {
  const parts = segments(path);
  if (!parts.length) throw new Error('Cannot overwrite the database root in the demo.');
  let node = root;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (next === null || typeof next !== 'object') node[part] = {};
    node = node[part] as Tree;
  }
  const last = parts[parts.length - 1];
  // Like Realtime Database, writing null (or an empty object) removes the node.
  if (isEmpty(value)) delete node[last];
  else node[last] = clone(value);
}

export function getDatabase(_app?: unknown): Database {
  return database;
}

export function ref(_db: Database, path = ''): DatabaseReference {
  const parts = segments(path);
  return { path: parts.join('/'), key: parts.length ? parts[parts.length - 1] : null };
}

export async function get(reference: DatabaseReference): Promise<DataSnapshot> {
  const value = clone(read(reference.path));
  return {
    key: reference.key,
    exists: () => !isEmpty(value),
    val: () => (value === undefined ? null : value),
  };
}

export async function set(reference: DatabaseReference, value: unknown): Promise<void> {
  write(reference.path, value);
}

export async function update(reference: DatabaseReference, values: Record<string, unknown>): Promise<void> {
  for (const [child, value] of Object.entries(values)) {
    write(`${reference.path}/${child}`, value);
  }
}

// Push IDs sort by creation time, like Firebase's.
let lastPushTime = 0;
let pushCounter = 0;
function pushId(): string {
  const now = Date.now();
  pushCounter = now === lastPushTime ? pushCounter + 1 : 0;
  lastPushTime = now;
  return `-${now.toString(36).padStart(9, '0')}${pushCounter.toString(36).padStart(4, '0')}`;
}

export function push(
  parent: DatabaseReference,
  value?: unknown,
): DatabaseReference & Promise<DatabaseReference> {
  const child = ref(database, `${parent.path}/${pushId()}`);
  const done = value === undefined ? Promise.resolve(child) : set(child, value).then(() => child);
  return Object.assign(done, child);
}

export function serverTimestamp(): number {
  return Date.now();
}

/** Clears the whole tree. Used by tests. */
export function resetMemoryDatabase(): void {
  for (const key of Object.keys(root)) delete root[key];
}
