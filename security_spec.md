# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Unauthenticated writes are blocked across all collections except one-time SHA-256 `keyHash`-scoped terminal license claims on `/licenseKeys/{keyHash}`.
2. Every `/shops/{shopId}` document and its subcollections (`/orders`, `/expenses`, `/backups`) are strictly private to `ownerUid == request.auth.uid` (or bootstrapped system admin `onlychaudhry564@gmail.com`). Orders allow `open`, `settled`, `held`, `voided`, and `refunded` statuses. Staff PINs and passwords are NEVER stored in Firestore. Backups are structured immutable recovery snapshots containing shop settings (including compact logo/custom QR rasters), categories, menu items, floor tables, orders, expenses, shifts, and optional customers with bounded lists (`categories <= 40`, `menuItems <= 120`, `tables <= 60`, `recentOrders <= 40`, `recentExpenses <= 40`, `recentShifts <= 15`, `customers <= 80`).
3. `/publicShops/{shopId}` stores strictly non-PII public store metadata (including website domain, bill partner `trivoxsolutions.online`, and sorted category summaries) and requires `isPublished == true` for public reads (`get`/`list`). Writes (including catalog updates and orphan item deletions) require `ownerUid == request.auth.uid`.
4. `/publicShops/{shopId}/webOrders/{orderId}` can be created only by verified signed-in users (`customerUid == request.auth.uid`) with `status == 'pending'`, optional bounded `customerPhone`/`deliveryAddress`, and once terminal (`'completed'` or `'cancelled'`), cannot be modified except by the shop owner or admin.
5. Every `createdAt` and `updatedAt` timestamp must equal `request.time`. Every ID must match `^[a-zA-Z0-9_-]+$` and `size() <= 128`.
6. `/licenseKeys/{keyHash}` and `/adminLicenses/{keyHash}` can ONLY be created, listed, revoked, modified, or deleted by the Master Provider Admin (`onlychaudhry564@gmail.com`). Shop terminals possessing a valid 64-hex-char SHA-256 `{keyHash}` can `get` that non-PII license record and perform a one-time atomic claim setting `activatedShopId` (when `status == 'active'`, `activatedShopId == ''`, and `assignedShopId` matches `*` or the claimed `shopId`). `/licenseKeys` stores zero PII.
7. `/shopVaults/{keyHash}` stores zero-PII catalog, table, branding, and recent non-PII operational state (`recentOrders <= 40`, `recentExpenses <= 40`, `recentShifts <= 15`, `summary`, `backupTimestampIso`, `backupTimestampMs`) — strictly NO customer records/phones/addresses, NO staff PINs/passwords, NO owner email/phone/address — keyed by 64-hex license `keyHash` so new devices activating with Shop Name + License Key immediately restore their old menu, logo, custom QR, tables, orders, expenses, shifts, and recovery snapshot while previous devices stay logged in; only the verified `ownerUid` or admin can write/update/delete, and `list` is restricted strictly to `isAdmin()`.
8. `/appConfig/androidRelease` stores the non-PII Android APK release manifest (`versionCode`, `versionName`, `apkUrl`, `releaseNotes`, `mandatory`). Any terminal can `get` `androidRelease` to check for data-safe APK updates; only the Master Provider Admin (`onlychaudhry564@gmail.com`) can write, update, list, or delete it.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read on `/shops/SHOP-LHR-01` -> DENIED.
2. Verified user A reading user B's `/shops/SHOP-LHR-01` -> DENIED.
3. Verified user creating `/shops/SHOP-LHR-01` with `ownerUid: "someone-else"` -> DENIED (Identity Spoofing).
4. Verified user adding an unexpected shadow field `isVerified: true` on `/shops/{shopId}` -> DENIED (`hasOnly` guard).
5. Unverified email (`email_verified: false`) attempting admin access even with admin email -> DENIED (Email Spoofing).
6. Creating `/shops/SHOP-LHR-01/orders/ord1` with a client-forged `createdAt` timestamp != `request.time` -> DENIED.
7. Oversized ID `a`.repeat(200) in document path -> DENIED (`isValidId` guard).
8. Public visitor reading `/publicShops/SHOP-PRIVATE` where `isPublished == false` -> DENIED.
9. Public website customer creating `webOrders` with pre-approved `status: 'completed'` -> DENIED (State Shortcutting).
10. Customer updating a `webOrder` after `status == 'completed'` -> DENIED (Terminal State Lock).
11. Customer updating another customer's `webOrder` -> DENIED.
12. Querying `/shops` without `ownerUid == request.auth.uid` filter -> DENIED (`allow list` enforces `resource.data.ownerUid == request.auth.uid`).
13. Non-admin user creating, listing, or revoking a key in `/licenseKeys` or `/adminLicenses` -> DENIED.
14. Non-admin user attempting to overwrite `activatedShopId` on an already-claimed `/licenseKeys/{keyHash}` or change `status`/`expiresAt` -> DENIED.
15. Non-admin user writing `/appConfig/androidRelease` or another user overwriting `/shopVaults/{keyHash}` owned by another `ownerUid` -> DENIED.
16. Listing `/shopVaults` without admin privileges -> DENIED.
