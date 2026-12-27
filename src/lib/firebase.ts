import { initializeApp, getApps } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  inMemoryPersistence,
  initializeAuth,
  setPersistence,
  signInWithEmailAndPassword,
  type Auth,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

function createAuth(): Auth {
  try {
    return initializeAuth(app, {
      persistence: [
        browserLocalPersistence,
        browserSessionPersistence,
        inMemoryPersistence,
      ],
    });
  } catch {
    return getAuth(app);
  }
}

export const auth = createAuth();

const GATEWAY_EMAIL = 'portal-gateway@tileshop.local';
const GATEWAY_PASS = 'ATR-GatePass-9872!#';

let inFlightGatewaySession: Promise<User> | null = null;

export async function ensureGatewaySession(): Promise<User> {
  try {
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
  } catch {
    // Ignore storage readiness errors and proceed to sign in
  }

  if (auth.currentUser) {
    return auth.currentUser;
  }

  if (inFlightGatewaySession) {
    return inFlightGatewaySession;
  }

  inFlightGatewaySession = (async () => {
    try {
      const cred = await signInWithEmailAndPassword(auth, GATEWAY_EMAIL, GATEWAY_PASS);
      return cred.user;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('DB_TIMEOUT') || msg.includes('auth/internal-error')) {
        try {
          await setPersistence(auth, inMemoryPersistence);
          const cred = await signInWithEmailAndPassword(auth, GATEWAY_EMAIL, GATEWAY_PASS);
          return cred.user;
        } catch (retryErr) {
          console.error('Gateway connection error after fallback:', retryErr);
          throw retryErr;
        }
      }
      console.error('Gateway connection error:', err);
      throw err;
    } finally {
      inFlightGatewaySession = null;
    }
  })();

  return inFlightGatewaySession;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function extractFriendlyError(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (!error) return fallback;
  const raw = error instanceof Error ? error.message : String(error);
  let msg = raw;
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed?.error) msg = parsed.error;
  } catch {
    // Plain error string
  }

  if (msg.includes('auth/invalid-credential') || msg.includes('auth/wrong-password') || msg.includes('auth/user-not-found')) {
    return 'Invalid User ID or password.';
  }
  if (msg.includes('auth/requires-recent-login')) {
    return 'Please enter your current password to update the Owner password.';
  }
  if (msg.includes('auth/weak-password')) {
    return 'Password must be at least 6 characters long.';
  }
  if (msg.includes('auth/too-many-requests')) {
    return 'Too many attempts. Wait a moment and try again.';
  }
  if (msg.includes('auth/network-request-failed')) {
    return 'Network error. Check your internet connection.';
  }
  if (msg.includes('DB_TIMEOUT')) {
    return 'Browser storage timed out while signing in. Please refresh and try again.';
  }
  if (msg.includes('Quota exceeded')) {
    return 'Daily Firestore free-tier quota exceeded. It resets at midnight Pacific time.';
  }
  if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
    return 'Permission denied by Firestore security rules for this account or action.';
  }
  if (msg.length > 180) {
    return fallback;
  }
  return msg;
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'settings', 'shop'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration: client is offline.');
      return false;
    }
    return true;
  }
}

export const firebaseProjectInfo = {
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId,
  authDomain: firebaseConfig.authDomain,
};
