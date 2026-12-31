# Sending madAuth's SMS codes with Twilio

A madAuth [webhook](https://github.com/inouiw/madAuth/blob/main/docs/server.md#webhooks) receiver as a small Node.js server. It sends the SMS codes (`sms.send_code`) with [Twilio](https://www.twilio.com/docs/messaging). It:

- checks that madAuth signed each call
- answers `200` only after Twilio has queued the SMS. Otherwise it answers `502`, and madAuth tells the user that it can't be sent right now
- passes every other call on to the receiver that sends your e-mails.

## Together with your e-mails

madAuth calls one `WEBHOOK_URL` for everything, so this receiver goes in front of the one that sends the e-mails:

```
madAuth ──> twilio-sms ──(everything but SMS codes)──> e.g. sendgrid-postmark-mailer
```

Set `OTHER_CALLS_URL` to the other receiver's URL. It gets each call unchanged, with madAuth's signature, and checks it as if madAuth had called; its answer goes back to madAuth, also the one to the sign-up check (`user.signing_up`). Any receiver works that checks madAuth's signature, e.g. [`sendgrid-postmark-mailer`](../sendgrid-postmark-mailer) or [`aws-ses-mailer`](../aws-ses-mailer) with `WebhookKeysUrl` or `WebhookSecret` (not with `MadauthRoleArn`: AWS would see this receiver as the caller).

Without `OTHER_CALLS_URL`, an e-mail is answered with `400`, so madAuth reports it, and other calls with `204`.

## 1. Set up Twilio

1. Get a sender: a number that can send SMS, or a [Messaging Service](https://www.twilio.com/docs/messaging/services) with several. Many countries want it registered first (e.g. A2P 10DLC or a verified toll-free number in the US).
2. Under **Messaging** → **Settings** → **Geo permissions**, allow only the countries your users are in. This is the best protection against [SMS pumping](https://www.twilio.com/docs/glossary/what-is-sms-pumping-fraud), where someone has codes sent to expensive numbers.
3. Create an [API key](https://www.twilio.com/docs/iam/api-keys/keys-in-console) for this receiver, best a **Restricted** one that may only create messages. This receiver does not take the account's Auth Token, which can do everything and can't be revoked for one service alone.

## 2. Settings

madAuth 0.7.5 and newer sign every call with an Ed25519 key (`v1a`) and publish its public key at `<MADAUTH_ISSUER>/.well-known/webhook-keys.json`. This receiver fetches it from there, so the two share no secret. Check that the list has a key:

```bash
curl https://example.com/.well-known/webhook-keys.json
```

A madAuth server without a webhook key (`{"keys":[]}`) signs with its `WEBHOOK_SECRET` alone (`v1`): give this receiver the same one as `WEBHOOK_SECRET`. With both set, either signature is accepted, e.g. while you [move to the key](https://github.com/inouiw/madAuth/blob/main/docs/server.md#moving-a-receiver-to-v1a). Calls older than five minutes are refused.

| Variable | Required | Description |
| --- | --- | --- |
| `WEBHOOK_KEYS_URL` | this or `WEBHOOK_SECRET` | madAuth's `<MADAUTH_ISSUER>/.well-known/webhook-keys.json`. https, except on this machine. |
| `WEBHOOK_SECRET` | this or `WEBHOOK_KEYS_URL` | The madAuth server's `WEBHOOK_SECRET`, if it has one. |
| `TWILIO_ACCOUNT_SID` | yes | `AC…`, from the Twilio console. |
| `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` | yes | The API key (`SK…`) and its secret. |
| `TWILIO_FROM` | yes | Your Twilio number (`+15551234567`), an alphanumeric sender ID where countries allow one, or the SID of a Messaging Service (`MG…`). |
| `OTHER_CALLS_URL` | no | The receiver of all other calls, see [above](#together-with-your-e-mails). https, except on this machine. |
| `TWILIO_API_URL` | no | The API of another [Twilio region](https://www.twilio.com/docs/global-infrastructure/using-the-twilio-rest-api-in-a-non-us-region), if it offers messaging there, with an API key created in it, e.g. `https://api.dublin.ie1.twilio.com`. Default: `https://api.twilio.com`. |
| `PORT` | no | Default: `8080`. |

A missing or malformed setting ends the process at the start, with a message that says which.

## 3. Run it

The build is one file without dependencies, `dist/main.mjs`, for any host with Node.js 22.13 or newer.

```bash
git clone https://github.com/inouiw/madAuth-webhooks.git
```

```bash
cd madAuth-webhooks/twilio-sms && npm install && npm run build
```

Copy `.env.example` to `.env`, fill it in, and start it:

```bash
npm start
```

On a server, copy `dist/main.mjs` there and run `node main.mjs` with the settings in the environment, e.g. as a systemd service, or in a container:

```bash
docker run -d --env-file .env -p 8080:8080 -v "$PWD/dist/main.mjs:/main.mjs:ro" --user node node:22-alpine node /main.mjs
```

The receiver speaks plain HTTP. madAuth only calls `https` URLs, except on the same machine, so put it behind your reverse proxy or your platform's HTTPS. It answers `POST` on every path and is safe to expose: whatever madAuth didn't sign is refused.

## 4. Connect madAuth

Set `WEBHOOK_URL` on the madAuth server to this receiver, add `sms.send_code` to its `WEBHOOK_EVENTS`, next to the types the other receiver handles, and restart it:

```
WEBHOOK_URL=https://sms.example.com/webhook
WEBHOOK_EVENTS=email.send_verification,email.send_password_reset,email.send_signin_link,email.send_already_registered,email.send_password_reset_no_password,email.send_email_change,email.send_email_changed,email.send_sign_in_hint,email.send_no_account,email.send_impersonated,sms.send_code
```

A madAuth server from before 0.5 calls it `sms.code`, which works too.

## 5. Test

Add a phone number to your account in your app. If no SMS arrives:

- **The madAuth server's log** says `Webhook "…" failed: HTTP <status>`:
  - `401`: the signature didn't match. `WEBHOOK_KEYS_URL` isn't this server's key list, or the two secrets differ.
  - `503`: the receiver can't fetch the keys from `WEBHOOK_KEYS_URL`.
  - `400`: the receiver doesn't send this type; its log says what to change.
  - `502`: Twilio (or the receiver at `OTHER_CALLS_URL`) refused the message or didn't answer within 8 seconds; the receiver's log has the reason.
- **Twilio's log** (**Monitor** → **Logs** → **Messaging**) shows what happened to an SMS that Twilio accepted, e.g. that a carrier filtered it.

## Changing the text

Edit `smsText` in [`src/templates.ts`](src/templates.ts) and build again. It fits one message segment; a longer text, or one with characters outside the GSM alphabet, costs more. The e-mail texts in the same file are unused here.
