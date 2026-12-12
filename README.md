# SmartAqua Pro

IoT-based aquarium monitoring and automation system with rule-based prescriptive analytics, focused on small freshwater (goldfish) aquariums. An ESP32 device sends readings to Firebase; the system classifies the tank as NORMAL, WARNING or CRITICAL and recommends maintenance from predefined IF-THEN rules (no machine learning or prediction).

- **Web app:** https://smartaqua-pro.vercel.app
- **Android APK:** [SmartAquaPro-v1.0.0.apk](https://github.com/gehleegian/smart-aqua-pro-v1/releases/download/apk-v1.0.0-2/SmartAquaPro-v1.0.0.apk) (v1.0.0, build 2)
- **Mobile repository:** https://github.com/gehleegian/smart-aqua-mobile

## Features by role

A new account with no organization can only add a device or wait for an invite. The full permission matrix is in [docs/access-model.md](docs/access-model.md).

### All roles
- Email verification, password reset and branded SmartAqua Pro emails
- Temporary-password accounts with a forced password change on first sign-in
- Notifications inbox
- Settings (profile, notification preferences, push alerts) and Support messages
- Multi-factor authentication (TOTP), shown when `NEXT_PUBLIC_MFA_TOTP_ENABLED` is `true`

### Platform Admin
- System overview across organizations
- Organizations: create accounts, resend temporary passwords, suspend and reactivate
- User directory
- Device inventory
- Rules and species editor with approval
- Activity logs across organizations
- Read-only access to aquarium data; optional MFA requirement for admin actions

### Organization Owner
- Device claiming by QR code or device ID and claim code (the first claim creates the organization)
- Aquarium profiles and setup wizard: dimensions, water volume, filtration, fish and bioload, threshold review
- Dashboard, live monitoring and assessment for every tank in the organization
- History charts and data logs
- Alerts and rule-based recommendations (apply or dismiss)
- Device control (feeder, light, filter), command history and automation schedules
- Maintenance logging and history
- Monitoring reports (PDF and CSV), on demand, weekly and monthly
- Team: invite caretakers, assign tanks, manage co-owners
- Organization activity logs

### Caretaker
- Joins by invite and sees only assigned aquariums
- Dashboard, live monitoring, assessment and history
- Alerts and recommendations (apply or dismiss)
- Device control (feed, light, filter)
- Maintenance logging and reports
- May claim a device of their own, which creates their own organization

## Tech stack

Next.js 16, React 19, TypeScript, Tailwind CSS 4; Firebase Authentication, Cloud Firestore, Realtime Database, Cloud Storage, Cloud Functions (Node 22) and Cloud Messaging; Brevo for email; ESP32 firmware; Vercel hosting; Playwright and the Node test runner.

## System requirements

- **Development:** Node.js 22, npm, Git, Firebase CLI, Java (for the emulators)
- **Web app:** current Chrome, Edge, Firefox or Safari; internet connection
- **Android app:** Android 7.0 (API 24) or newer
- **Hardware:** SmartAqua ESP32 device with sensors, 2.4 GHz Wi-Fi, continuous power

## Install and configure

```sh
git clone https://github.com/gehleegian/smart-aqua-pro-v1.git
cd smart-aqua-pro-v1
npm ci
npm --prefix functions ci
cp .env.example .env.local
```

Fill in `.env.local` from Firebase Console → Project settings → General → Your apps. Never commit it.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Web app config |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | Authentication domain |
| `NEXT_PUBLIC_FIREBASE_DATABASE_URL` | Realtime Database URL |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Firebase project ID |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | Bucket for report files |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | Cloud Messaging sender |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | Web app ID |
| `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` | Analytics ID (optional) |
| `NEXT_PUBLIC_FIREBASE_FUNCTIONS_REGION` | Callable region (`asia-southeast1`) |
| `NEXT_PUBLIC_FIREBASE_APP_CHECK_SITE_KEY` | App Check site key (optional) |
| `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | Web push public key (optional) |

## Firebase setup

1. Create a Firebase project on the Blaze plan. Enable Email/Password authentication, Cloud Firestore, Realtime Database and Storage.
2. Deploy rules and indexes:
   ```sh
   firebase deploy --only firestore,database,storage --project <project-id>
   ```
3. Set the function secrets (the CLI prompts for each value):
   ```sh
   firebase functions:secrets:set BREVO_API_KEY --project <project-id>
   firebase functions:secrets:set CLAIM_CODE_PEPPER --project <project-id>
   ```
4. Create `functions/.env.<project-id>` (gitignored) with these parameters:

   | Parameter | Purpose |
   |---|---|
   | `SMARTAQUA_MAIL_FROM_EMAIL` | Verified Brevo sender address (required to send email) |
   | `SMARTAQUA_MAIL_FROM_NAME` | Sender display name |
   | `SMARTAQUA_APP_URL` | Web app URL used in email links |
   | `SMARTAQUA_SUPPORT_EMAIL` | Address that receives support messages |
   | `REQUIRE_PLATFORM_ADMIN_MFA` | Require TOTP for platform-admin actions |

5. Deploy the functions: `firebase deploy --only functions --project <project-id>`

For an existing project with data, follow [docs/migration-live.md](docs/migration-live.md).

## Run locally

- **Demo (emulators only, seeded):** `npm run demo`, then open the printed URL. It never touches the live project. Accounts and options are in [docs/demo.md](docs/demo.md).
- **Against your Firebase project:** `npm run dev`, then open http://localhost:3000

## Tests

```sh
npm run lint
npm run lint:functions
npm run build
npm run test:rule-engine   # unit tests
npm run test:security      # rules, authorization and account tests (emulators)
npm run test:smoke         # Playwright end-to-end tests (emulators)
```

The other `test:*` scripts are listed in `package.json`. These are software tests; sensor accuracy and equipment switching need physical hardware verification.

## Deploy

- **Web (Vercel):** `vercel deploy --prod` from an up-to-date `main`. See [docs/deploy.md](docs/deploy.md).
- **Firebase:** `firebase deploy --only firestore,database,storage,functions --project <project-id>`

## Demo simulator

For presentations without hardware, the scheduled function `demoTelemetrySimulator` writes demo telemetry every 30 seconds. It only affects a tank when both its server-side `device_registry` entry and its aquarium are flagged `demo`. It is demo data, not sensor readings.

**Kill switch:** set `enabled` to `false` (or delete it) in the Firestore document `system_config/demoSimulator`.

## Team

Davao del Norte State College

| Member | Role |
|---|---|
| Wendyl Ziv S. Arellano | Backend Developer |
| Dennis Mark L. Jamero | Lead Developer |
| Gian Carlo R. Marin | IoT & Hardware |
