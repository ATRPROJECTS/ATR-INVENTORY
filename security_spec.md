# Security Specification — TileDesk Firestore Rules

## 1. Data Invariants
1. **No Access Without Active Profile**: An authenticated Firebase Auth session alone grants zero access to business collections. `users/{uid}` must exist with `active == true`.
2. **Role-Backed Screen Enforcement**: Allowed screens are stored in `roles/{roleId}.screens`. Every business collection checks `hasScreen(...)` or `isAdmin()` directly in Firestore rules—never trusting client navigation alone.
3. **PII Isolation**: User email addresses inside `users/{uid}` are readable only by the owning user or an active Admin.
4. **Immutable Audit History**: `stockLogs` cannot be modified or deleted by any client. `userId` must equal `request.auth.uid`, and `createdAt` must equal `request.time`.
5. **Store Keeper Traceability**: Store keeper (and any non-Admin user updating stock) must provide a valid `vendor` (`OrientBell`, `Mapei`, `Cera`, or `GeoGrace`) and a non-empty `billNumber` on every `stockLogs` record.
6. **Quantity & Billing Integrity**: Tile `boxes` can never be negative. Bills enforce `0 <= paid <= tot`, `bal == tot - paid`, rupee-rounded integer `tot`, and atomic sync via `getAfter` where applicable.
7. **Compressed Cloud-Only Bills**: Bills are hidden from roles without `bill` or `dues` screen access (e.g., Store keeper cannot read or list bills).
8. **Admin Lockout Prevention**: `roles/admin.screens` must always include `roles`, preventing Admin from locking themselves out.
9. **Note on `email_verified`**: Because logins map internally to `username@tileshop.local` with no OTP or email verification flow, rules intentionally authenticate against the Admin-managed `users/{uid}` document (`active == true`) instead of `request.auth.token.email_verified == true`.

## 2. "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unprofiled Login Read**: Signed-in Auth user with no `users/{uid}` doc tries `get /tiles/2001F`.
2. **Deactivated User Read**: User with `active: false` tries `list /bills`.
3. **Self-Registration Escalation**: Signed-in user with no profile tries `create /users/{ownUid}` with `roleId: "admin"`.
4. **Shadow Field Injection**: Sales creates a bill containing an extra key `{ isPaidOverride: true }`.
5. **Store Keeper Reads Bills**: Store keeper tries `list /bills` or `get /bills/b1`.
6. **Store Keeper Missing Vendor/Bill No**: Store keeper creates `stockLogs/l1` with `vendor: ""` or `billNumber: ""`.
7. **Store Keeper Edits Price**: Store keeper updates `tiles/2001F` modifying `retailRate` or `name`.
8. **Sales Creates Tile / Deletes Bill**: Sales tries `create /tiles/NEW1` or `delete /bills/b1`.
9. **Overpayment / Negative Balance**: Sales updates `bills/b1` with `paid: tot + 100` or `bal: -100`.
10. **Terminal State Tampering**: Sales updates an already-paid bill (`st == 'p'`) to change `tot` or `paid`.
11. **Stock Log Spoofing / Tampering**: Store keeper creates `stockLogs/l2` with another user's `userId` or attempts `update /stockLogs/l1`.
12. **ID Poisoning & Negative Stock**: User passes a 200-char ID or sets `tiles/2001F.boxes = -5`.
