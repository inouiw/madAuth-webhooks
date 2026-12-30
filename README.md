# madAuth webhooks

Webhook receivers for [madAuth](https://github.com/inouiw/madAuth), the self-hostable sign-in service.

madAuth sends no e-mails or SMS itself. When a user signs up, resets a password, asks for a sign-in link or needs a code on their phone, the madAuth server hands the message to a **webhook receiver**: one URL of yours that it calls with a signed request. The same receiver can also decide who may sign up and learn what happened (sign-ins, deleted accounts, role changes). See [Webhooks](https://github.com/inouiw/madAuth/blob/main/docs/server.md#webhooks) in the madAuth docs for every call and its fields.

This repository holds receivers you can run as they are or copy into your own project.

| Receiver | What it does | Use it for |
| --- | --- | --- |
| [`dev-receiver`](dev-receiver) | Prints each e-mail and SMS in the terminal, with its link and code. Can refuse sign-ups by e-mail domain. | Development on your machine |
| [`aws-ses-mailer`](aws-ses-mailer) | An AWS Lambda function that sends the e-mails with Amazon SES and the SMS codes with Amazon SNS. Comes with an AWS SAM template and step-by-step setup. | Production on AWS |
| [`sendgrid-postmark-mailer`](sendgrid-postmark-mailer) | A small Node.js server that sends the e-mails with SendGrid or Postmark. | Production on any host |
| [`twilio-sms`](twilio-sms) | A small Node.js server that sends the SMS codes with Twilio, and passes all other calls on to the receiver that sends the e-mails. | SMS codes, in front of any other receiver |
| [`azure-communication-services`](azure-communication-services) | An Azure Function that sends the e-mails and SMS codes with Azure Communication Services. **Microsoft retires both on September 30, 2028.** | Existing Azure Communication Services resources |

Each folder stands alone: it has its own `package.json`, tests and README. What they share (the texts, the signature check) is an identical copy in each.

## Start in a minute

With a madAuth server set up by `npx @madauth/server init`:

```bash
git clone https://github.com/inouiw/madAuth-webhooks.git
```

```bash
cd madAuth-webhooks/dev-receiver && npm install
```

```bash
WEBHOOK_URL=http://localhost:8790/webhook npm run dev
```

No secret is needed: madAuth signs every call with its webhook key, and the receiver checks the signature with the public key it fetches from `http://localhost:8787/.well-known/webhook-keys.json` (`WEBHOOK_KEYS_URL`). Sign up in your app, and the confirmation e-mail appears in this terminal.

## What every receiver does

A receiver is a small HTTP endpoint. The ones here follow the same rules, and yours should too:

1. **Verify the signature first, on the raw body.** Calls are signed in the [Standard Webhooks](https://www.standardwebhooks.com/) format: `v1a` with madAuth's Ed25519 webhook key, whose public keys madAuth publishes at `<MADAUTH_ISSUER>/.well-known/webhook-keys.json`, and `v1` with `WEBHOOK_SECRET` if the server has one. In JavaScript, `verifyWebhook` with `webhookKeys` from `@madauth/server/webhook` (madAuth 0.7.5 or newer) does it, see [Signatures](https://github.com/inouiw/madAuth/blob/main/docs/server.md#signatures); other languages can use a Standard Webhooks library. Answer `401` to anything else. On AWS, a Lambda function can let IAM check the calls instead (`WEBHOOK_AUTH=aws-iam`): it answers `401` to a call without IAM authentication and `403` to any caller but madAuth's role, see [the aws-ses-mailer](aws-ses-mailer#aws-iam-instead-of-the-secret).
2. **Answer 2xx to an e-mail or SMS only once it is on its way**, e.g. after your mail or SMS service accepted it. madAuth waits for the answer and tells the user if it could not be sent.
3. **Answer within 10 seconds** (5 seconds for events such as `user.signed_up`). madAuth does not retry.
4. **Answer `204` to types you don't handle.** madAuth only sends the types listed in its `WEBHOOK_EVENTS`, so list what your receiver handles there.

## Contributing a receiver

Receivers for other mail and SMS services and platforms are welcome, e.g. SMTP, Resend or Cloudflare Workers.

- Put it in a folder of its own, named after what it does, with a README that takes a reader from nothing to a received e-mail.
- Keep it small and easy to copy: one handler, the e-mail texts in one place, few dependencies.
- Take the texts, the signature check and the handling of the calls from the existing ones: list the new folder in [`scripts/sync-shared.mjs`](scripts/sync-shared.mjs) and run it, which copies `templates.ts`, `webhook.ts` and `receiver.ts`. What is left to write is the request to your service.
- Add tests for the signature check and for each call type it handles, and add the folder to the matrix in [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
- Follow the four rules above.

Open an issue first if you are unsure whether a receiver fits.

## License

[MIT](LICENSE)
