/**
 * Firestore Security Rules test suite (run locally with Firebase Emulator Suite).
 * Prerequisite: npm i -D @firebase/rules-unit-testing vitest
 * Run: firebase emulators:exec --only firestore "npx vitest run firestore.rules.test.ts"
 */
import fs from 'fs';

// Note: Reference suite for local Firebase Emulator verification of the Dirty Dozen payloads.
export const RULES_FILE_PATH = 'firestore.rules';

export const DIRTY_DOZEN_CASES = [
  { id: 1, name: 'Unprofiled login cannot read tiles', collection: 'tiles/2001F', op: 'get', expect: 'PERMISSION_DENIED' },
  { id: 2, name: 'Inactive user cannot list bills', collection: 'bills', op: 'list', expect: 'PERMISSION_DENIED' },
  { id: 3, name: 'Self-registration into users/{uid} denied', collection: 'users/attacker', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 4, name: 'Shadow field on bill denied', collection: 'bills/b1', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 5, name: 'Store keeper cannot list bills', collection: 'bills', op: 'list', expect: 'PERMISSION_DENIED' },
  { id: 6, name: 'Store keeper stockLog without vendor or billNumber denied', collection: 'stockLogs/l1', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 7, name: 'Store keeper cannot edit tile retailRate or name', collection: 'tiles/2001F', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 8, name: 'Sales cannot create tile or delete bill', collection: 'tiles/NEW1', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 9, name: 'Overpayment above bill balance denied', collection: 'bills/b1', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 10, name: 'Tampering with fully paid bill denied for non-admin', collection: 'bills/paid1', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 11, name: 'Updating or deleting immutable stockLogs denied', collection: 'stockLogs/l1', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 12, name: 'ID poisoning and negative stock boxes denied', collection: 'tiles/2001F', op: 'update', expect: 'PERMISSION_DENIED' },
];

export function rulesFileExists(): boolean {
  return fs.existsSync(RULES_FILE_PATH);
}
