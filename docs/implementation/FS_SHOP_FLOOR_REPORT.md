# FABLE_SUGGESTIONS workstream: Shop floor operation and safety

FS-33, FS-34, FS-35, FS-59, FS-60, FS-87 — "Fast, bilingual floor capture with offline support and exception reporting."
Built 2026-11-27 on `feat/fs-shop-floor-safety` (cut from `feat/olo-phase7` at 2127dc6).

## 6 December 2026 update

FS-34 extends the existing offline floor app with the current press shift's jobs. The server reads the factory shift calendar and scheduled press slots. It includes a dated and shifted legacy assignment only when the job has no active schedule slot. The device keeps job numbers, statuses and press names for the current employee and company, marks a saved copy with its timestamp, and clears it at shift handover or sign-out. The list stays read-only. The capture queue continues to send its existing idempotent commands.

The focused database fixture exercised the overnight shift, exact boundary, duplicate slot handling, restricted roles and company scoping. The phone-sized Chromium fixture restored the saved list after a reload and expired it at shift change. Repeat this on an installed factory device after the migration is applied. Other stations need their own authoritative shift assignments before they can use the same cached view.

All eight station pages link to printable English and Hindi quick guides. [Training and feedback delivery](FS_RELEASE_FACTORY_PILOT_REPORT.md#6-december-2026-update)

## Starting point (audit)

`FS_PROGRESS.json` listed all six as NOT_STARTED in this checkout and in the Codex worktrees. Pieces already in the code that this
work builds on rather than copies:

- AP-095 English / Hindi labels on the press workstation, press station, bundles and mobile hub (`lib/i18n/floor.ts`).
- AP-094 phone queue (IndexedDB) and `public.ap_offline` with request-ID idempotency (press pushes, loading scans, QC samples).
- AP-023 dictation (`components/ui/voice-input.tsx`), html5-qrcode scanner on the loading station, FS-36 wall and Realtime.

Missing: a floor hub per station, operator PIN/badge on shared tablets, web-app manifest and service worker, a bilingual "both" mode,
any help call, any safety module, voice notes. Found and fixed one integration bug: `next.config.ts` sent
`Permissions-Policy: camera=(), microphone=()`, which blocks the in-browser QR scanner and dictation site-wide.

## What each item does now

| FS | What it does | Where |
| -- | -- | -- |
| 33 | `/floor` hub; one screen per station (press, saw, ageing, QC bench, packing, gate, furnace, stores) doing one task at a time: start the station's own capture screen, call for help, daily check, report an incident. Buttons ≥ 64 px, number pad, colour + sound + vibration feedback, bright-light theme, scan press QR to choose (labels at `/floor/labels`). Shared tablet: operator PIN (bcrypt, 5 wrong tries → 5-minute lock) or badge QR → 15-minute operator token, renewed by each entry; every floor entry keeps the operator and the signed-in account. | `components/modules/floor/*`, `app/(dashboard)/floor/*` |
| 34 | Installable app (`app/manifest.ts`, icons, `public/sw.js`, `public/offline.html`). Static files cache-first; floor pages network-first with the last good copy; data and writes never cached. Help calls, incident reports and daily checks are queued on the phone and sent once through `ap_offline`; "n waiting to sync" badge. Refused queued entries from all staff are listed to supervisors at `/floor/sync`. Sign-out clears kept pages, station cache and operator. | `public/sw.js`, `lib/floor/device.ts` |
| 35 | ~150 new floor labels in English and Hindi in the existing catalogue (parity test applies). Per-person "Both" mode: main language with the other under key buttons. DD-MM-YYYY (IST) and lakh grouping on floor screens. | `lib/i18n/floor-shop.ts`, `floor-language.tsx` |
| 59 | Four buttons per station (maintenance, die shop, quality, material). One live call per press per department; a second press returns the waiting call. Named people (up to 5 per department) or the department roles are notified. Live board with "On my way" / "Resolved"; caller told when closed. Wall turns the press amber. Response and resolution time by department (median, average, % acknowledged within 5 min). | `help-call.tsx`, `/floor/help`, `/floor/help/database`, wall |
| 60 | Incident / near-miss report in under a minute (alerts by severity); investigation with root-cause type; corrective actions are tasks in the existing task engine; closure only when actions are done (high/critical needs one completed). Permits to work (hot work, confined space, work at height, electrical isolation): issued by a supervisor other than the requester after every precaution, ≤ 12 h, signed on by the worker, signed off by a supervisor. Daily furnace / press / area checks (one per press per day; Not OK → urgent task + alert; wet charge says "Do not charge the furnace"). PPE register with replacement due. Days since the last recordable incident on the wall and safety overview. | `/safety/*`, `safety.tsx` |
| 87 | Camera button (compressed on the phone to ≤ 1600 px JPEG) and voice-note button (≤ 60 s) on incidents, permits, help calls, checklists, breakdowns (maintenance screen) and NCRs. Private `floor-media` bucket (images + audio, 5 MB); the gateway links a file only after checking the stored object, folder, type and size. | `media-capture.tsx`, `lib/floor/media-upload.ts` |

## Database

Migration `supabase/migrations/20261128100000_fs_shop_floor_safety.sql` (additive). **Applied to hosted AlExMS on 2026-11-27** in four parts
(ledger 20261127084130, …084156, …084323, …084342 — `fs_shop_floor_safety_1_tables` … `_4_offline_language_storage`); all 19 function
bodies verified by md5 against the repo file, RLS on all 10 tables, bucket and policies present, `anon` cannot execute `ap_floor`.

- Tables: `floor_operator_pins`, `floor_operator_tokens`, `floor_help_routes`, `floor_help_calls`, `safety_incidents`,
  `safety_permits`, `safety_checklist_templates` (furnace / press / area defaults seeded per company on first read),
  `safety_checklist_runs`, `ppe_issues`, `floor_media`; column `user_language_preferences.bilingual`.
- Every table has `company_id`, RLS on, no direct grants; reads and writes go through `public.ap_floor`, which takes company and
  actor from the session. Only `floor_help_calls` and `safety_incidents` get a company-scoped read policy (internal roles) so
  Realtime can deliver them; both are added to the `supabase_realtime` publication.
- `public.ap_offline` re-created with three more allowed entries; `public.ap_language` accepts `bilingual`.
- Storage bucket `floor-media` (private, 5 MB, image + audio types) with company-folder read/insert policies.

Roles: floor capture — every internal role except viewer; viewers read. Investigate / close incidents, issue / sign off permits,
issue badges, see refused queue entries — owner, admin, factory manager, production manager. PPE — those plus inventory manager
(quality reads). Help routing — owner, admin, factory manager. Dealers never reach any of it.

## Checks

- `tests/fs-shop-floor-sql.test.mjs` — 14 tests on the replayed migration chain (PIN lock and token, badges, help calls, routing,
  response report, incidents with actions, days since incident, permits, checklists, PPE, media path/type/size checks, offline
  queue + supervisor list, bilingual, live read policy and company isolation).
- `tests/fs-shop-floor.test.mjs` — 12 tests (QR parsing, PIN rule parity with SQL, permit window and precaution parity, photo
  sizing and paths, Indian formats, labels in both languages, offline allow-list parity, manifest / service worker / icons,
  Permissions-Policy, routes, gateway command parity, wall / mobile / maintenance integration).
- `scripts/fs-shop-floor-capture.mjs` — drives every flow in Chromium on synthetic data and writes the 28 screenshots in
  `docs/evidence/FS_SHOP_FLOOR/`. Preview: launch config `fs-shop-floor-screens` (port 4197).

## Before go-live

1. ~~Apply the migration to hosted Supabase~~ — done 2026-11-27. Deploy the app code to match.
2. On a factory tablet: install the app, scan a printed press label, record a voice note, take a photo, drop Wi-Fi and raise a
   help call, then restore it.
3. Have a supervisor review the Hindi wording (`lib/i18n/floor-shop.ts` and the checklist items in the migration).
4. Name the people for each help-call department at `/floor/help/database` (default: department roles).
5. Print press QR labels (`/floor/labels`) and operator badges (`/floor/pin`); each operator sets a PIN.
