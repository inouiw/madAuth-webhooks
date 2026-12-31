# Sending madAuth's e-mails with SendGrid or Postmark

A madAuth [webhook](https://github.com/inouiw/madAuth/blob/main/docs/server.md#webhooks) receiver as a small Node.js server. It sends the confirmation, password-reset, sign-in and address-change e-mails with [SendGrid](https://sendgrid.com/) or [Postmark](https://postmarkapp.com/): you choose with the key you set. It:

- checks that madAuth signed each call
- renders the e-mail ([`src/templates.ts`](src/templates.ts)) with the link and the 6-digit code
- switches the service's click and open tracking off for these e-mails: tracking would lead the links, which sign in and reset passwords, through the service's servers
- answers `200` only after the service has accepted the e-mail. Otherwise it answers `502`, and madAuth tells the user that it can't be sent right now.

Other calls (the sign-up check and events) are answered with `204`, which allows sign-ups. For SMS codes, put [`twilio-sms`](../twilio-sms) in front of it.

## 1. Set up the mail service

**SendGrid**

1. Under **Settings** → **Sender Authentication**, authenticate your domain (DNS records), so that you can send from an address at it.
2. Under **Settings** → **API Keys**, create a key with **Restricted Access** and only **Mail Send**: that is all this receiver needs.

**Postmark**

1. Under **Sender Signatures**, add and verify your domain (DKIM and Return-Path records).
2. Create a server and copy its **Server API token**. The e-mails go through its transactional stream `outbound`.
3. A new account can only send to addresses at your own domain until Postmark has approved it.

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
| `MAIL_FROM` | yes | Sender, e.g. `Example <no-reply@example.com>`, at the domain from step 1. |
| `SENDGRID_API_KEY` | one of the two | Sends with SendGrid. |
| `POSTMARK_SERVER_TOKEN` | one of the two | Sends with Postmark. |
| `SENDGRID_API_URL` | no | `https://api.eu.sendgrid.com` for an EU subuser. Default: `https://api.sendgrid.com`. |
| `POSTMARK_MESSAGE_STREAM` | no | Another transactional message stream. Default: `outbound`. |
| `PORT` | no | Default: `8080`. |

A missing or malformed setting ends the process at the start, with a message that says which.

## 3. Run it

The build is one file without dependencies, `dist/main.mjs`, for any host with Node.js 22.13 or newer.

```bash
git clone https://github.com/inouiw/madAuth-webhooks.git
```

```bash
cd madAuth-webhooks/sendgrid-postmark-mailer && npm install && npm run build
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

Set these on the madAuth server and restart it:

```
WEBHOOK_URL=https://mailer.example.com/webhook
WEBHOOK_EVENTS=email.send_verification,email.send_password_reset,email.send_signin_link,email.send_already_registered,email.send_password_reset_no_password,email.send_email_change,email.send_email_changed,email.send_sign_in_hint,email.send_no_account,email.send_impersonated
```

`email.send_signin_link` switches the passwordless e-mail link on; leave it out to keep it off. `email.send_email_change` and `email.send_email_changed` let users change their address (madAuth 0.7.14 or newer), and `email.send_impersonated` tells a user that someone acts as them (0.7.17 or newer); leave them out on an older server, which refuses types it doesn't know. `email.send_sign_in_hint` and `email.send_no_account` are the sign-in hint of a madAuth newer than 0.7.17: after a sign-in that failed, the address is told how it signs in, or that it has no account. Leave `email.send_no_account` out to never write to an address without an account, and both out on an older server. The names from before madAuth 0.5 (`email.verify`, …) work too.

## 5. Test

Sign up in your app with an address you can read. If no e-mail arrives:

- **The madAuth server's log** says `Webhook "…" failed: HTTP <status>`:
  - `401`: the signature didn't match. `WEBHOOK_KEYS_URL` isn't this server's key list, or the two secrets differ.
  - `503`: the receiver can't fetch the keys from `WEBHOOK_KEYS_URL`.
  - `400`: the receiver doesn't send this type; its log says what to change.
  - `502`: SendGrid or Postmark refused the message or didn't answer within 8 seconds; the receiver's log has the reason.
- **The service's activity log** (SendGrid: **Activity**; Postmark: the stream's **Activity**) shows what happened to an e-mail it accepted, e.g. a bounce.

## Changing the e-mails

Edit [`src/templates.ts`](src/templates.ts) and build again. Each call contains the user's language as `data.locale` (e.g. `de-CH`), if you want to send translated e-mails. The notice of an impersonation (`email.send_impersonated`) is in German for a German locale already; its locale is the one of the person who acts as the user.
