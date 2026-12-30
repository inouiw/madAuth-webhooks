// The settings, from the function app's application settings (see README.md).
import { acsMail, acsSms, managedIdentity } from './acs.js';
import { apiUrlFromEnv, createReceiver, setting, signatureFromEnv, type Env, type Receiver } from './receiver.js';

/** The receiver the settings describe, or what is wrong with them. */
export function receiverFromEnv(env: Env, fetchImpl?: typeof fetch): { receiver: Receiver } | { problem: string } {
  const signature = signatureFromEnv(env);
  if ('problem' in signature) return signature;

  const acs = apiUrlFromEnv(env, 'ACS_ENDPOINT');
  if ('problem' in acs) return { problem: `${acs.problem} It is the endpoint of your Communication Services resource, e.g. https://example.communication.azure.com.` };
  const mailFrom = setting(env, 'MAIL_FROM');
  const smsFrom = setting(env, 'SMS_FROM');
  if (!mailFrom && !smsFrom) return { problem: 'Set MAIL_FROM to send e-mails, SMS_FROM to send SMS codes, or both.' };
  if (mailFrom && !/^[^\s@<>"]+@[^\s@<>"]+$/.test(mailFrom)) {
    return { problem: `MAIL_FROM must be an address alone, e.g. no-reply@example.com (Azure keeps the name shown with it in the domain's MailFrom addresses), but is "${mailFrom}".` };
  }
  const endpoint = setting(env, 'IDENTITY_ENDPOINT');
  const header = setting(env, 'IDENTITY_HEADER');
  if (!endpoint || !header) return { problem: 'This app has no managed identity (IDENTITY_ENDPOINT and IDENTITY_HEADER are not set): switch it on under Settings > Identity.' };

  const token = managedIdentity({ endpoint, header, clientId: setting(env, 'AZURE_CLIENT_ID'), fetch: fetchImpl });
  const options = { endpoint: acs.url, token, fetch: fetchImpl };
  return {
    receiver: createReceiver({
      ...signature,
      sendMail: mailFrom ? acsMail({ ...options, from: mailFrom }) : { missing: "An e-mail arrived, but MAIL_FROM is not set: set it, or take the e-mails out of the madAuth server's WEBHOOK_EVENTS." },
      sendSms: smsFrom ? acsSms({ ...options, from: smsFrom }) : { missing: "An SMS code arrived, but SMS_FROM is not set: set it, or take sms.send_code out of the madAuth server's WEBHOOK_EVENTS." },
      fetch: fetchImpl,
    }),
  };
}
