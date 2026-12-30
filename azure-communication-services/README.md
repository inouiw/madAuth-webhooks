# Sending madAuth's e-mails and SMS codes with Azure Communication Services

> [!WARNING]
> **Microsoft retires Azure Communication Services Email and SMS on September 30, 2028**, and has limited them for new customers since October 23, 2026: see the [retirement guide](https://learn.microsoft.com/azure/communication-services/acs-retirement-and-breaking-changes-guide). Use this receiver if you already have a resource with a verified domain or a phone number. For a new setup, take [`sendgrid-postmark-mailer`](../sendgrid-postmark-mailer) and [`twilio-sms`](../twilio-sms) instead, which also run on Azure (e.g. App Service or Container Apps).

A madAuth [webhook](https://github.com/inouiw/madAuth/blob/main/docs/server.md#webhooks) receiver as an Azure Function (Node.js, v4 programming model). It sends the e-mails with [Azure Communication Services Email](https://learn.microsoft.com/azure/communication-services/concepts/email/email-overview) and the SMS codes with [its SMS](https://learn.microsoft.com/azure/communication-services/concepts/sms/concepts), either or both. It:

- checks that madAuth signed each call
- signs in to Azure Communication Services with the function app's managed identity, so there is no access key to keep
- switches click and open tracking off for these e-mails: tracking would lead the links, which sign in and reset passwords, through Azure's servers
- answers `200` only after Azure has accepted the message. Otherwise it answers `502`, and madAuth tells the user that it can't be sent right now.

Other calls (the sign-up check and events) are answered with `204`, which allows sign-ups.

## 1. What you need

- A Communication Services resource. For e-mails, an Email Communication Services resource with a verified domain, [connected](https://learn.microsoft.com/azure/communication-services/quickstarts/email/connect-email-communication-resource) to it; for SMS, a phone number of the resource that can send SMS.
- The [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli), signed in (`az login`), and Node.js 22.13 or newer.

## 2. Build

```bash
git clone https://github.com/inouiw/madAuth-webhooks.git
```

```bash
cd madAuth-webhooks/azure-communication-services && npm install && npm run build
```

`dist/` is then the whole function app: the bundle `index.mjs`, `host.json` and `package.json`.

## 3. Create the function app

In a resource group of yours, e.g. `madauth`, with your own names (the storage account's and the app's must be unique in Azure):

```bash
az storage account create --resource-group madauth --name madauthwebhooks --location westeurope --sku Standard_LRS --allow-blob-public-access false
```

```bash
az functionapp create --resource-group madauth --name example-madauth-webhooks --storage-account madauthwebhooks --flexconsumption-location westeurope --runtime node --runtime-version 22
```

Give it a managed identity. The command prints its `principalId`:

```bash
az functionapp identity assign --resource-group madauth --name example-madauth-webhooks
```

Let that identity use the Communication Services resource, and nothing else (`az communication show --resource-group <group> --name <name> --query id` prints the resource's ID). A new role can take some minutes to work:

```bash
az role assignment create --role "Communication and Email Service Owner" --assignee-object-id <principalId> --assignee-principal-type ServicePrincipal --scope <resource ID>
```

## 4. Settings

madAuth 0.7.5 and newer sign every call with an Ed25519 key (`v1a`) and publish its public key at `<MADAUTH_ISSUER>/.well-known/webhook-keys.json`. This receiver fetches it from there, so the two share no secret. Check that the list has a key:

```bash
curl https://example.com/.well-known/webhook-keys.json
```

A madAuth server without a webhook key (`{"keys":[]}`) signs with its `WEBHOOK_SECRET` alone (`v1`): give this receiver the same one as `WEBHOOK_SECRET`. With both set, either signature is accepted, e.g. while you [move to the key](https://github.com/inouiw/madAuth/blob/main/docs/server.md#moving-a-receiver-to-v1a). Calls older than five minutes are refused.

| Application setting | Required | Description |
| --- | --- | --- |
| `WEBHOOK_KEYS_URL` | this or `WEBHOOK_SECRET` | madAuth's `<MADAUTH_ISSUER>/.well-known/webhook-keys.json`. https, except on this machine. |
| `WEBHOOK_SECRET` | this or `WEBHOOK_KEYS_URL` | The madAuth server's `WEBHOOK_SECRET`, if it has one. |
| `ACS_ENDPOINT` | yes | The Communication Services resource's endpoint, e.g. `https://example.communication.azure.com`. |
| `MAIL_FROM` | for e-mails | The sender's address alone, e.g. `no-reply@example.com`, one of the domain's MailFrom addresses. The name shown with it is set there too. |
| `SMS_FROM` | for SMS codes | The resource's number, e.g. `+18001110000`. |
| `AZURE_CLIENT_ID` | no | The client ID of a user-assigned managed identity, if the app uses one instead of its own. |

```bash
az functionapp config appsettings set --resource-group madauth --name example-madauth-webhooks --settings WEBHOOK_KEYS_URL=https://example.com/.well-known/webhook-keys.json ACS_ENDPOINT=https://example.communication.azure.com MAIL_FROM=no-reply@example.com
```

Azure sets `IDENTITY_ENDPOINT` and `IDENTITY_HEADER` itself.

## 5. Deploy

```bash
(cd dist && zip -r ../function.zip .)
```

```bash
az functionapp deployment source config-zip --resource-group madauth --name example-madauth-webhooks --src function.zip
```

## 6. Connect madAuth

Set these on the madAuth server and restart it. Add `sms.send_code` for SMS codes:

```
WEBHOOK_URL=https://example-madauth-webhooks.azurewebsites.net/api/webhook
WEBHOOK_EVENTS=email.send_verification,email.send_password_reset,email.send_signin_link,email.send_already_registered,email.send_password_reset_no_password,email.send_email_change,email.send_email_changed
```

The function's URL is public: the function itself refuses what madAuth didn't sign. `email.send_signin_link` switches the passwordless e-mail link on; leave it out to keep it off. `email.send_email_change` and `email.send_email_changed` let users change their address (madAuth 0.7.14 or newer). The names from before madAuth 0.5 (`email.verify`, …) work too.

## 7. Test

Sign up in your app with an address you can read. If no e-mail arrives:

- **The madAuth server's log** says `Webhook "…" failed: HTTP <status>`:
  - `401`: the signature didn't match. `WEBHOOK_KEYS_URL` isn't this server's key list, or the two secrets differ.
  - `503`: the receiver can't fetch the keys from `WEBHOOK_KEYS_URL`.
  - `400`: the receiver doesn't send this type; its log says what to change.
  - `502`: Azure Communication Services refused the message or didn't answer within 8 seconds; the receiver's log has the reason. `Denied`, `401` or `403` there means that the identity's role is missing or not in effect yet.
  - `500`: a setting is missing or malformed; the function's log says which.
  - `no answer within 10000 ms` once in a while is a cold start of the function: the user can retry at once. An [always ready instance](https://learn.microsoft.com/azure/azure-functions/flex-consumption-how-to#set-always-ready-instance-counts) avoids it, for a price.
- **The function's log**: Azure portal → the function app → **Log stream**, or Application Insights.
- An e-mail or SMS that Azure accepted can still fail later, e.g. bounce: Azure Monitor and Event Grid tell.

## Changing the texts

Edit [`src/templates.ts`](src/templates.ts), build and deploy again. Each call contains the user's language as `data.locale` (e.g. `de-CH`), if you want to send translated messages.
