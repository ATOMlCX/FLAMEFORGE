import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { ProjectData } from '../types/project';
import { computeProjectDuration } from '../engine/timebase';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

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

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export function subscribeToAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await ensureUserProfile(result.user);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function ensureUserProfile(user: User): Promise<void> {
  const profilePath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || 'Creator').slice(0, 120),
        email: (user.email || 'user@example.com').slice(0, 254),
        defaultFps: 30,
        defaultAspectRatio: '16:9',
        defaultPreviewQuality: 'half',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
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
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google to sync projects to the cloud.');
  }

  const cleanId = project.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const docPath = `projects/${cleanId}`;
  const ref = doc(db, 'projects', cleanId);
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
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        name: project.name.slice(0, 120) || 'Untitled Project',
        fps: Math.max(12, Math.min(120, project.fps)),
        width: Math.max(128, Math.min(4096, project.width)),
        height: Math.max(128, Math.min(4096, project.height)),
        aspectRatio: project.aspectRatio,
        clipCount: Math.min(500, project.clips.length),
        durationSec,
        timeline: timelineMap,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function listCloudProjects(): Promise<CloudProjectSummary[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const pathStr = 'projects';
  try {
    const q = query(collection(db, pathStr), where('ownerId', '==', user.uid), limit(30));
    const snap = await getDocs(q);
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
  const user = auth.currentUser;
  if (!user) return;
  const docPath = `projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
