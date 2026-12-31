# Development receiver

Receives madAuth's [webhook](https://github.com/inouiw/madAuth/blob/main/docs/server.md#webhooks) calls on your machine and prints them instead of sending e-mails or SMS: each confirmation, reset and sign-in e-mail appears in the terminal with its link and its 6-digit code, and each SMS code with its number.

```
[webhook] E-mail to ada@example.com: Confirm your e-mail address (localhost:5173)
  Link: http://localhost:5173/#madauth_verify=H48qfE43P9QS291GUN_RCsmoHgB0V_JuLtHIj0a-q4Q
  Code: 513 416

[webhook] SMS to +41791234567: Sign in (localhost:5173)
  Code: 355 069
```

It uses the real path: the madAuth server signs each call and this receiver verifies the signature, as a receiver in production does.

## Run it

You need Node.js 22.13 or newer.

```bash
git clone https://github.com/inouiw/madAuth-webhooks.git
```

```bash
cd madAuth-webhooks/dev-receiver && npm install
```

Give it the `WEBHOOK_URL` of your madAuth server (it is in the `.env` that `npx @madauth/server init` wrote): copy `.env.example` to `.env` and fill it in. Then start it:

```bash
npm run dev
```

It listens on the port of `WEBHOOK_URL`, by default `http://localhost:8790/webhook`. You can also pass the values in the environment instead of `.env`:

```bash
WEBHOOK_URL=http://localhost:8790/webhook npm run dev
```

It checks each call's signature:

- **`v1a`**, madAuth's webhook key (madAuth 0.7.5 or newer; `init` sets one up): with the public keys from `WEBHOOK_KEYS_URL`, by default `http://localhost:8787/.well-known/webhook-keys.json`, madAuth's default port. Set it when the server runs elsewhere, e.g. `WEBHOOK_KEYS_URL=http://localhost:3000/.well-known/webhook-keys.json` through your app's proxy. No secret is shared.
- **`v1`**, the shared secret: set `WEBHOOK_SECRET` to the server's, for a server that has one (e.g. from before 0.7.5). With both, either signature is accepted. `WEBHOOK_KEYS_URL=` (empty) checks `v1` alone.

The madAuth server only sends the types listed in its `WEBHOOK_EVENTS`. To see everything here, list them all on the server:

```
WEBHOOK_EVENTS=email.send_verification,email.send_password_reset,email.send_signin_link,email.send_already_registered,email.send_password_reset_no_password,email.send_email_change,email.send_email_changed,email.send_sign_in_hint,email.send_no_account,email.send_impersonated,sms.send_code,user.signing_up,user.signed_up,user.email_verified,user.email_changed,user.password_reset,user.password_changed,user.signed_in,user.session_ended,user.deleted,user.claims_changed,user.second_factor_enabled,user.second_factor_disabled,user.recovery_code_used,user.method_added,user.method_removed,user.sign_in_reset,user.impersonated,user.api_key_created,user.api_key_revoked
```

`email.send_impersonated` and `user.impersonated` need madAuth 0.7.17; an older server refuses types it doesn't know. `email.send_sign_in_hint` and `email.send_no_account` are the sign-in hint of a madAuth newer than 0.7.17: after a sign-in that failed, the address is told how it signs in, or that it has no account. Leave `email.send_no_account` out to never write to an address without an account, and both out on an older server.

`user.signed_in` shows the new session's id and device (browser, system, IP address) and `user.session_ended` which session ended and why (madAuth 0.7.5). Objects with an id and a name (an API key, a passkey) are printed as `name (id)`.

`email.send_signin_link` switches the passwordless e-mail link on and `sms.send_code` SMS codes as a second factor (madAuth 0.5): their links and codes appear here like the others.

These are the names of madAuth 0.5. A server from before sends `email.verify`, `email.reset`, `email.signin`, `email.already_registered`, `email.no_password`, `sms.code` and `signup.before`, and this receiver understands those too.

## Try the sign-up check

With `user.signing_up` in the server's `WEBHOOK_EVENTS`, this receiver decides who may sign up, with a password, with Google or with GitHub. Start it with `ALLOWED_EMAIL_DOMAINS` and sign-ups from other domains are refused with a message:

```bash
ALLOWED_EMAIL_DOMAINS=example.com npm run dev
```

## If nothing appears

- **`Rejected a call with a wrong signature`**: `WEBHOOK_KEYS_URL` isn't this server's `/.well-known/webhook-keys.json`, or it lists no key (a server without a webhook key signs with `WEBHOOK_SECRET` alone: set the same one here); or the server and the receiver have different `WEBHOOK_SECRET` values.
- **`Could not fetch the webhook keys`**: the madAuth server isn't reachable at `WEBHOOK_KEYS_URL`.
- **The madAuth server logs `Webhook "email.send_verification" … failed`** (or `"sms.send_code"`): the receiver is not running, or `WEBHOOK_URL` on the server points elsewhere.
- **A madAuth server in Docker** reaches a receiver on your machine at `http://host.docker.internal:8790/webhook`.

## The code

[`src/receiver.ts`](src/receiver.ts) is also a small example of a receiver: it verifies the signature with `verifyWebhook` (and the keys of `webhookKeys`) from `@madauth/server/webhook` on the raw body, then answers each `type`. To send real e-mails and SMS, see the [Amazon SES mailer](../aws-ses-mailer).
