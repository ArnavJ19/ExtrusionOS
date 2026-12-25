# Dealers, deployment and rollback

## Dealers day to day

| Task | Where |
|---|---|
| Add a dealer | Dealers, Add a dealer. The short code starts every number of that dealer and cannot change later |
| Give an existing dealer record a system | Dealers, Without a system |
| Create the dealer owner's login | The dealer's page, Logins. Hand over the username and password in person |
| Forgotten password | The dealer's owner: Module settings, Logins and passwords. For the owner's own login: Omalco, on the dealer's page |
| Shared counter computer | The dealer's owner signs in on that computer: Module settings, Shared counter computers. Each person sets a PIN under Overview, My PIN |
| WhatsApp messages | Omalco creates each template in the WhatsApp account and records its name; the dealer's owner switches the message on; staff record the customer's consent on the customer page |
| A dealer's own number or email address | Omalco: the dealer's Module settings, Messages from customers. For WhatsApp it is the phone number ID of the WhatsApp account, not the phone number |
| Answer customers | Commercial operations, Customer messages |
| Let the AI work | The dealer's owner: AI sales, How the AI works. Start with the trial, read what it would have sent, then "A person approves each message" |
| The AI does something wrong | AI sales, Stop the AI now. What waits is kept; nothing more leaves |
| Customers often leave out the length | The dealer's owner: Module settings, Business rules, "Length when a customer names none". Empty: the customer is asked |
| "Not certain" beside a message | Ask the customer, then choose "The customer has it" or "Send again" |
| Internet stops | On each counter device, once: Commercial operations, Work offline, Keep a copy on this device |
| Work inside a dealer | Open its system; the name at the top shows which dealer is open |
| Close or delete a dealer | The dealer's page, Remove. Deleting is possible only while nothing was recorded |
| Supply a dealer's request | Omalco staff without a role open Dealer Inventory System and see the approved requests of all dealers |

## Before deploying

1. Take a database backup and note its time.
2. Confirm that the hosted database has every earlier migration of this branch, including the Reports and Documents Centre.
3. Settle the owner's decisions in [VERIFICATION.md](VERIFICATION.md).

## Deploy

1. The files `20261224300000` to `20261224680000` are on the hosted project since 25 December 2026 and must not be edited. A change needs a new migration. `20261224690000` (money in stored papers) still has to be applied before the first dealer signs in.
2. Run `node scripts/check-migration-checksums.mjs`.
3. Deploy the application. Without the migrations, the dealer pages say that the database upgrade is missing; the rest of ExtrusionOS works as before.
4. The owner adds the dealers and their owners' logins. At the first sign-in each dealer's owner completes the onboarding: business details, bank accounts and stores. Nothing else opens before that. People, racks and rules follow.
5. Follow the acceptance checklist, then the data migration.

## Environment variables

All are server settings. None may start with `NEXT_PUBLIC_`.

| Variable | Needed for | If empty |
|---|---|---|
| `NVIDIA_API_KEY` | AI reading of enquiries | Staff enter the lines; everything else works |
| `TRADE_AI_MODEL`, `NVIDIA_MODEL` | Choosing the model | The built-in default |
| `NVIDIA_BASE_URL`, `NVIDIA_MAX_TOKENS` | Another endpoint, a token limit | NVIDIA's address, 4096 |
| `RESEND_API_KEY`, `EMAIL_FROM` | Emailing quotations | The screen says email is not set up |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp messages | Messages wait, and are dropped after 48 hours |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | Delivered, read and STOP | Messages still leave; their later state is unknown |
| `INBOUND_EMAIL_SECRET` (16 characters or more) | Emails that become enquiries | Incoming email is refused |
| `OCR_PROVIDER`, `OCR_API_KEY`, `OCR_ENDPOINT_URL` | Reading photos and scans from customers | They wait for a person |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Alerts on phones | The page "Alerts on this phone" says that they are not set up; the list in the app works |
| `CRON_SECRET` | The hourly check through the cron route; sending messages and AI sales every two minutes | Only the database schedule runs; no message leaves and the AI does nothing |
| `SUPABASE_SERVICE_ROLE_KEY` | Photos and papers, logins, PIN sign-in, messages, the hourly check | Those steps fail with a message |

AI reading also needs two switches: external AI in the company settings, and AI in the dealer's Module settings.

**WhatsApp of a dealer.** Add the dealer's number to the same WhatsApp business account, so that the one access token can send from it, and point the webhook of the account to `/api/whatsapp/webhook`. A message to a number that no dealer has goes to Omalco as before.

**Incoming email.** The mail provider posts each mail to `/api/email/inbound` with the header `x-email-webhook-secret` and the fields `messageId, to, fromEmail, fromName, subject, textBody, receivedAt, verified, attachments`. Send `verified: true` only when the provider checked SPF or DKIM.

## Hourly check

Where `pg_cron` exists, the migration schedules `trade-sweep` at 20 minutes past each hour. The cron route `/api/cron/hourly` calls the same function. Running twice does no harm. It releases expired reservations, expires quotations, raises and clears alerts, escalates, opens scheduled counts and sends the evening summary.

A second job, `trade-clock`, runs at half past each hour. After 02:00 India time it compares the stock of every dealer with its ledger, once a day, and looks for patterns worth a look; after 09:00 it lists late work for the managers of each site. On Mondays from 08:00 it tells the owner that the weekly report is ready. The hourly check runs the same steps, so they also happen without `pg_cron`.

**If the nightly stock check finds a difference:** open Checks by the system, open each bundle named, count it, and ask for a correction. A line that is not about a bundle (ledger chain, accounting entry) goes to Omalco. Do not correct tables by hand.

## Rollback

| Situation | Action |
|---|---|
| A fault in the screens | Redeploy the previous version. The tables stay and hurt nothing |
| One dealer must stop | Close the dealer |
| The scheduled checks must stop | `select cron.unschedule('trade-sweep')` and `select cron.unschedule('trade-clock')` |
| The migrations must be undone before any real posting | Restore the backup |
| After real postings | Do not drop the tables: bundles share the ExtrusionOS stock ledger. Restore to a point in time, or keep the data and switch the module off |

## Local checks

```bash
node --no-warnings --experimental-strip-types --test tests/trade-*.test.mjs
node --no-warnings --experimental-strip-types scripts/dealer-ims-preview.mjs > preview.log   # the app on a synthetic database
node scripts/verify-dealer-ims-browser.mjs preview.log                                       # drives the screens as real roles
node scripts/verify-dealer-ims-postgres.mjs                                                  # simultaneous sessions; needs a local PostgreSQL
```
