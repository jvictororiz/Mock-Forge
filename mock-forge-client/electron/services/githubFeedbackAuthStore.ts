import { app, safeStorage } from 'electron';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { StoredGitHubAuth } from '../../shared/githubFeedback';

const FILE_NAME = 'github-feedback-auth.bin';

function authPath(): string {
  return join(app.getPath('userData'), FILE_NAME);
}

export async function loadGitHubFeedbackAuth(): Promise<StoredGitHubAuth | null> {
  const path = authPath();
  if (!existsSync(path) || !(await safeStorage.isAsyncEncryptionAvailable())) return null;
  try {
    const { result } = await safeStorage.decryptStringAsync(readFileSync(path));
    const parsed = JSON.parse(result) as StoredGitHubAuth;
    if (!parsed?.accessToken || !parsed.user?.login) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function saveGitHubFeedbackAuth(auth: StoredGitHubAuth | null): Promise<void> {
  const path = authPath();
  if (!auth) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('encryption_unavailable');
  }
  writeFileSync(path, await safeStorage.encryptStringAsync(JSON.stringify(auth)));
}
