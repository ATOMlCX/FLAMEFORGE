import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const draftPath = path.resolve(process.cwd(), 'DRAFT_firestore.rules');
const activeRules = fs.existsSync(rulesPath)
  ? fs.readFileSync(rulesPath, 'utf8')
  : fs.readFileSync(draftPath, 'utf8');

test('Firestore rules: enforces rules_version 2 and default-deny catch-all', () => {
  assert.match(activeRules, /rules_version\s*=\s*'2';/);
  assert.match(activeRules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
});

test('Firestore rules: protects /users PII to owner-only and disables list', () => {
  assert.match(activeRules, /match \/users\/\{userId\}/);
  assert.match(activeRules, /allow list:\s*if false;/);
  assert.match(activeRules, /request\.auth\.uid == userId/);
  assert.match(activeRules, /isValidUserProfile\(incoming\(\), userId\)/);
});

test('Firestore rules: protects /projects with verified owner, immutable fields, and scoped list', () => {
  assert.match(activeRules, /match \/projects\/\{projectId\}/);
  assert.match(activeRules, /allow list:\s*if isSignedIn\(\)\s*&&\s*existing\(\)\.ownerId == request\.auth\.uid;/);
  assert.match(activeRules, /isVerified\(\)/);
  assert.match(activeRules, /isValidId\(projectId\)/);
  assert.match(activeRules, /isValidCloudProject\(incoming\(\), projectId\)/);
  assert.match(activeRules, /incoming\(\)\.ownerId == existing\(\)\.ownerId/);
  assert.match(activeRules, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  assert.match(activeRules, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(activeRules, /affectedKeys\(\)\.hasOnly\(/);
});
