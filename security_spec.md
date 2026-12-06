# FrameForge Studio Firestore Security Specification

## 1. Data Invariants
- Every `/users/{userId}` document belongs exclusively to `request.auth.uid == userId`, contains PII (`email`), and is strictly unreadable and unwritable by any other user.
- Every `/projects/{projectId}` document must have `ownerId == request.auth.uid` on creation and `ownerId` is immutable on update.
- All list queries on `/projects` enforce `resource.data.ownerId == request.auth.uid` at the rule level.
- All timestamps (`createdAt`, `updatedAt`) are enforced against `request.time`; `createdAt` is immutable on update.
- All strings enforce explicit `.size()` boundaries matching `firebase-blueprint.json`; all IDs enforce `^[a-zA-Z0-9_-]+$` and `<= 128` chars.
- No raw video blobs are stored in Firestore; timeline maps are bounded structurally.

## 2. The Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Project Read**: `GET /projects/proj_1` with `auth == null`.
2. **Cross-User PII Read**: User B `GET /users/user_A` attempting to read User A's email.
3. **Unscoped List Scraping**: User B `LIST /projects` without filtering `ownerId == user_B`.
4. **Identity Spoofing on Create**: User A `CREATE /projects/proj_x` with `ownerId: "user_B"`.
5. **Unverified Email Write**: User with `email_verified: false` attempting `CREATE /projects/proj_x`.
6. **Shadow Field Injection**: `CREATE /projects/proj_x` with extra field `isAdmin: true`.
7. **Shadow Update Injection**: `UPDATE /projects/proj_x` adding `role: "admin"`.
8. **Immutable Owner Tampering**: `UPDATE /projects/proj_x` changing `ownerId` to `"user_B"`.
9. **Immutable Timestamp Tampering**: `UPDATE /projects/proj_x` modifying `createdAt`.
10. **Client-Forged Timestamp**: `CREATE /projects/proj_x` with `createdAt` != `request.time`.
11. **Path ID Poisoning**: `CREATE /projects/../../../etc` or 200-character junk ID.
12. **Oversized String / Resource Poisoning**: `UPDATE /projects/proj_x` with 500-character `name` or invalid `fps: 999`.
