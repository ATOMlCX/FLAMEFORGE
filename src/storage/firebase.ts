import type { FirebaseApp } from 'firebase/app';
import type { Auth, GoogleAuthProvider, User } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { ProjectData } from '../types/project';
import { computeProjectDuration } from '../engine/timebase';

interface FirebaseAuthRuntime {
  app: FirebaseApp;
  auth: Auth;
  googleProvider: GoogleAuthProvider;
  onAuthStateChanged: typeof import('firebase/auth').onAuthStateChanged;
  signInWithPopup: typeof import('firebase/auth').signInWithPopup;
  signOut: typeof import('firebase/auth').signOut;
}

interface FirebaseFirestoreRuntime {
  db: Firestore;
  mod: typeof import('firebase/firestore');
}

let authRuntimePromise: Promise<FirebaseAuthRuntime> | null = null;
let authRuntimeResolved: FirebaseAuthRuntime | null = null;
let firestoreRuntimePromise: Promise<FirebaseFirestoreRuntime> | null = null;
let connectionTested = false;

async function loadFirebaseAuthRuntime(): Promise<FirebaseAuthRuntime> {
  if (authRuntimeResolved) return authRuntimeResolved;
  if (!authRuntimePromise) {
    authRuntimePromise = Promise.all([import('firebase/app'), import('firebase/auth')]).then(
      ([appMod, authMod]) => {
        const app = appMod.getApps().length > 0 ? appMod.getApps()[0] : appMod.initializeApp(firebaseConfig);
        const auth = authMod.getAuth(app);
        const googleProvider = new authMod.GoogleAuthProvider();
        const runtime: FirebaseAuthRuntime = {
          app,
          auth,
          googleProvider,
          onAuthStateChanged: authMod.onAuthStateChanged,
          signInWithPopup: authMod.signInWithPopup,
          signOut: authMod.signOut,
        };
        authRuntimeResolved = runtime;
        return runtime;
      }
    );
  }
  return authRuntimePromise;
}

async function loadFirestoreRuntime(): Promise<FirebaseFirestoreRuntime> {
  if (!firestoreRuntimePromise) {
    firestoreRuntimePromise = Promise.all([loadFirebaseAuthRuntime(), import('firebase/firestore')]).then(
      ([authRuntime, fsMod]) => {
        const db = fsMod.getFirestore(authRuntime.app, firebaseConfig.firestoreDatabaseId);
        if (!connectionTested) {
          connectionTested = true;
          void fsMod
            .getDocFromServer(fsMod.doc(db, 'test', 'connection'))
            .catch((error: unknown) => {
              if (error instanceof Error && error.message.includes('the client is offline')) {
                console.error('Please check your Firebase configuration.');
              }
            });
        }
        return { db, mod: fsMod };
      }
    );
  }
  return firestoreRuntimePromise;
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
  path: string | null
): never {
  const currentUser = authRuntimeResolved?.auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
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

export function subscribeToAuth(callback: (user: User | null) => void): () => void {
  let cancelled = false;
  let unsubscribeInner: (() => void) | null = null;

  void loadFirebaseAuthRuntime()
    .then((rt) => {
      if (cancelled) return;
      unsubscribeInner = rt.onAuthStateChanged(rt.auth, callback);
    })
    .catch(() => {
      if (!cancelled) callback(null);
    });

  return () => {
    cancelled = true;
    unsubscribeInner?.();
  };
}

export async function signInWithGoogle(): Promise<User> {
  const rt = await loadFirebaseAuthRuntime();
  const result = await rt.signInWithPopup(rt.auth, rt.googleProvider);
  await ensureUserProfile(result.user);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  const rt = await loadFirebaseAuthRuntime();
  await rt.signOut(rt.auth);
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (!authRuntimeResolved && !authRuntimePromise) {
    return null;
  }
  try {
    const rt = authRuntimeResolved ?? (await authRuntimePromise);
    const user = rt?.auth.currentUser;
    if (!user) return null;
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function ensureUserProfile(user: User): Promise<void> {
  const profilePath = `users/${user.uid}`;
  const { db, mod } = await loadFirestoreRuntime();
  const ref = mod.doc(db, 'users', user.uid);
  try {
    const snap = await mod.getDoc(ref);
    if (!snap.exists()) {
      await mod.setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || 'Creator').slice(0, 120),
        email: (user.email || 'user@example.com').slice(0, 254),
        defaultFps: 30,
        defaultAspectRatio: '16:9',
        defaultPreviewQuality: 'half',
        createdAt: mod.serverTimestamp(),
        updatedAt: mod.serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

export interface CloudProjectSummary {
  id: string;
  name: string;
  fps: number;
  width: number;
  height: number;
  aspectRatio: ProjectData['aspectRatio'];
  clipCount: number;
  durationSec: number;
  timeline: ProjectData;
}

export async function saveProjectToCloud(project: ProjectData): Promise<void> {
  const rt = await loadFirebaseAuthRuntime();
  const user = rt.auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google to sync projects to the cloud.');
  }

  const { db, mod } = await loadFirestoreRuntime();
  const cleanId = project.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const docPath = `projects/${cleanId}`;
  const ref = mod.doc(db, 'projects', cleanId);
  const durationSec = Math.min(7200, Math.max(0, Number(computeProjectDuration(project.clips).toFixed(2))));

  // Store compact non-destructive timeline state (never raw media blobs)
  const timelineMap = {
    id: cleanId,
    name: project.name.slice(0, 120),
    fps: project.fps,
    width: project.width,
    height: project.height,
    aspectRatio: project.aspectRatio,
    previewQuality: project.previewQuality,
    backgroundColor: project.backgroundColor,
    tracks: project.tracks,
    clips: project.clips.slice(0, 500),
    beatMarkers: project.beatMarkers.slice(0, 300),
    captions: project.captions.slice(0, 300),
    captionStyle: project.captionStyle,
  };

  try {
    const existing = await mod.getDoc(ref);
    if (existing.exists()) {
      await mod.updateDoc(ref, {
        name: project.name.slice(0, 120) || 'Untitled Project',
        fps: Math.max(12, Math.min(120, project.fps)),
        width: Math.max(128, Math.min(4096, project.width)),
        height: Math.max(128, Math.min(4096, project.height)),
        aspectRatio: project.aspectRatio,
        clipCount: Math.min(500, project.clips.length),
        durationSec,
        timeline: timelineMap,
        updatedAt: mod.serverTimestamp(),
      });
    } else {
      await mod.setDoc(ref, {
        id: cleanId,
        ownerId: user.uid,
        name: project.name.slice(0, 120) || 'Untitled Project',
        fps: Math.max(12, Math.min(120, project.fps)),
        width: Math.max(128, Math.min(4096, project.width)),
        height: Math.max(128, Math.min(4096, project.height)),
        aspectRatio: project.aspectRatio,
        clipCount: Math.min(500, project.clips.length),
        durationSec,
        timeline: timelineMap,
        createdAt: mod.serverTimestamp(),
        updatedAt: mod.serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function listCloudProjects(): Promise<CloudProjectSummary[]> {
  const rt = await loadFirebaseAuthRuntime();
  const user = rt.auth.currentUser;
  if (!user) return [];
  const { db, mod } = await loadFirestoreRuntime();
  const pathStr = 'projects';
  try {
    const q = mod.query(mod.collection(db, pathStr), mod.where('ownerId', '==', user.uid), mod.limit(30));
    const snap = await mod.getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        name: String(data.name || 'Untitled Project'),
        fps: Number(data.fps || 30),
        width: Number(data.width || 1920),
        height: Number(data.height || 1080),
        aspectRatio: (data.aspectRatio || '16:9') as ProjectData['aspectRatio'],
        clipCount: Number(data.clipCount || 0),
        durationSec: Number(data.durationSec || 0),
        timeline: data.timeline as ProjectData,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, pathStr);
  }
}

export async function deleteCloudProject(projectId: string): Promise<void> {
  const rt = await loadFirebaseAuthRuntime();
  const user = rt.auth.currentUser;
  if (!user) return;
  const { db, mod } = await loadFirestoreRuntime();
  const docPath = `projects/${projectId}`;
  try {
    await mod.deleteDoc(mod.doc(db, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
