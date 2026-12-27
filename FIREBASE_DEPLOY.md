# Firebase Setup & Hosting Deployment Guide

This guide covers enabling username/password login, creating your first Admin user (without hardcoded passwords), and deploying **TileDesk** to Firebase Hosting with Cloud Firestore rules and indexes.

Current configured Firebase project:
- **Project ID:** `friendly-thunder-n3zd3`
- **Firestore Database ID:** `ai-studio-cc28559d-4512-4239-b535-78d7a07de310`

> To connect your own separate existing Firebase project later, replace `firebase-applet-config.json` with your project's Web App config (keeping `firestoreDatabaseId`, using `"(default)"` if your project uses the default database), update `"database"` inside `firebase.json` to match, and run `firebase use <your-project-id>`.

---

## Step 1: Enable Email/Password Sign-In
1. Open the [Firebase Console](https://console.firebase.google.com/) and select your project.
2. Navigate to **Build → Authentication → Sign-in method**.
3. Click **Email/Password**, toggle **Enable** ON, and click **Save**.
4. Do **not** enable Email link (passwordless) or OTP.

---

## Step 2: Create the First Admin Account (One-Time)
Because self-registration is disabled and passwords are never hardcoded:

1. In Firebase Console, go to **Authentication → Users → Add user**.
2. Enter email as `<yourusername>@tileshop.local` (for example: `owner@tileshop.local`) and choose a strong password.
3. Click **Add user**, then copy the generated **User UID**.
4. Go to **Build → Firestore Database**, and make sure you are viewing database `ai-studio-cc28559d-4512-4239-b535-78d7a07de310` (or your project's database).
5. Create a collection named `users` and add a document whose **Document ID** is that exact **User UID** with these fields:
   - `username` (string): `"owner"` (must match the part before `@tileshop.local`, lowercase)
   - `displayName` (string): `"Shop Owner"`
   - `email` (string): `"owner@tileshop.local"`
   - `roleId` (string): `"admin"`
   - `active` (boolean): `true`
   - `createdAt` (timestamp): current date/time
   - `createdBy` (string): `<same User UID>`
   - `updatedAt` (timestamp): current date/time
6. Sign in to the app with username `owner` and your password.
   - On first Admin sign-in, the app automatically creates default `settings/shop` and `roles/{admin,sales,store_keeper}` documents.
   - Open **Roles & users → Shop details** to enter your custom shop name, address, phone, and GSTIN.
   - Open **Stock → Preview & import CSV** to perform the one-time import of the 165-item tile catalog.
   - Open **Roles & users → Users → Add user** to create Sales and Store keeper accounts without being logged out.

---

## Step 3: Deploy to Firebase Hosting & Firestore Rules

Run these commands from the project folder on your computer:

```bash
# 1. Install Firebase CLI globally (if not installed)
npm install -g firebase-tools

# 2. Log in to your Google account
firebase login

# 3. Select your Firebase project
firebase use friendly-thunder-n3zd3

# 4. Install dependencies and build the production bundle into dist/
npm install
npm run build

# 5. Deploy Firestore rules, indexes, and Firebase Hosting together
firebase deploy --only firestore:rules,firestore:indexes,hosting
```

After deployment finishes, Firebase prints your live `https://<project-id>.web.app` URL. Share that URL with your staff—every phone, tablet, and desktop stays synced live.

---

## Optional: Run Security Rules Tests Locally with Emulator
```bash
npm install -D @firebase/rules-unit-testing vitest
firebase emulators:exec --only firestore "npx vitest run firestore.rules.test.ts"
```

---

## Security Notes
- Never commit service account keys or staff passwords.
- Review `firestore.rules` before broad rollout—specifically note that because username/password logins map to `@tileshop.local` with no email verification step, access is gated strictly on an active Admin-managed `users/{uid}` profile (`active == true`) and editable `roles/{roleId}.screens` allowlists.
- Bills are stored exclusively in Cloud Firestore using compact keys and are never persisted to browser `localStorage`.
