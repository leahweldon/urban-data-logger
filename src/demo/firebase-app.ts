// Stand-in for `firebase/app` in demo builds. Nothing is initialised and no
// network connection is made; see memory-db.ts for the database itself.
export interface FirebaseApp {
  readonly name: string;
  readonly options: Record<string, unknown>;
}

export function initializeApp(options: Record<string, unknown> = {}): FirebaseApp {
  return { name: '[demo]', options };
}
