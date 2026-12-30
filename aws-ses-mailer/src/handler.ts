// A madAuth webhook receiver on AWS Lambda (Function URL): sends madAuth's e-mails with Amazon SES and its
// SMS codes with Amazon SNS. It answers 200 only after SES or SNS has accepted a message, so madAuth knows
// whether it went out. It takes calls signed with madAuth's webhook key (v1a, checked with the public keys from
// WEBHOOK_KEYS_URL) or with WEBHOOK_SECRET (v1), or, behind a Function URL with AWS_IAM auth, only those of madAuth's
// role (MADAUTH_ROLE_ARN).
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import type { LambdaFunctionURLEvent, LambdaFunctionURLEventWithIAMAuthorizer, LambdaFunctionURLResult } from 'aws-lambda';
import { checkSignature, messageOf, parseCall, signatureGate, type SignatureGate, type Sms } from './webhook.js';

/**
 * Who may call: whoever signs the calls with madAuth's webhook key (v1a) or the shared secret (v1), or, behind a
 * Function URL with AWS_IAM auth, madAuth's role only. AWS checks the role's signature before this function runs, so
 * no secret is needed.
 */
export type Caller =
  /**
   * `webhookKeysUrl`: madAuth's `<MADAUTH_ISSUER>/.well-known/webhook-keys.json`, whose public keys check the `v1a`
   * signatures; `secret`: the same WEBHOOK_SECRET madAuth uses, for `v1`. At least one; with both, either signature
   * is accepted (while moving from the secret to the keys).
   */
  | { webhookKeysUrl: string; secret?: string }
  | { webhookKeysUrl?: string; secret: string }
  /** The ARN of the role madAuth signs its calls with (WEBHOOK_AUTH=aws-iam), e.g. `arn:aws:iam::123456789012:role/madauth-server`. */
  | { madauthRoleArn: string };

export type MailerOptions = Caller & {
  /** Sender, e.g. `"Example" <no-reply@example.com>`; its domain must be verified in SES. */
  from: string;
  /** Optional SES configuration set, e.g. to record bounces and complaints. */
  configurationSet?: string;
  ses: Pick<SESv2Client, 'send'>;
  /** Sends the SMS codes (`sms.send_code`). Without it, an SMS is answered with an error, so madAuth reports it. */
  sns?: Pick<SNSClient, 'send'>;
  /** Optional sender name shown instead of a number, where carriers support it (SNS `AWS.SNS.SMS.SenderID`). */
  smsSenderId?: string;
  /** Fetches madAuth's keys from `webhookKeysUrl`; the global fetch by default. */
  fetch?: typeof fetch;
};

/** A role's partition, account and name. An assumed role's ARN has no path, so a role is known by these. */
interface Role {
  partition: string;
  account: string;
  name: string;
}

// IAM's characters of role names and path segments.
const NAME = String.raw`[\w+=,.@-]+`;
const ROLE_ARN = new RegExp(String.raw`^arn:([\w-]+):iam::(\d{12}):role/(?:${NAME}/)*(${NAME})$`);
const ASSUMED_ROLE_ARN = new RegExp(String.raw`^arn:([\w-]+):sts::(\d{12}):assumed-role/(${NAME})/[^/]+$`);

/** The role of an ARN that matches `pattern` (partition, account and name in that order), or null. */
function roleOf(pattern: RegExp, arn: string): Role | null {
  const match = pattern.exec(arn);
  return match ? { partition: match[1]!, account: match[2]!, name: match[3]! } : null;
}

// Role names are unique regardless of case, so a role named with other cases is still the same role.
const sameRole = (a: Role, b: Role): boolean => a.partition === b.partition && a.account === b.account && a.name.toLowerCase() === b.name.toLowerCase();

/** How a call is checked, made once from the options: a malformed MADAUTH_ROLE_ARN or WEBHOOK_KEYS_URL refuses every call with 500. */
type Gate = SignatureGate | { role: Role; arn: string };

/** Whether madAuth's keys may be fetched from `url`: https (the keys decide which calls are madAuth's). */
const isHttps = (url: string): boolean => URL.canParse(url) && new URL(url).protocol === 'https:';

function gateOf(caller: Caller, fetchImpl?: typeof fetch): Gate {
  if (!('madauthRoleArn' in caller)) {
    const { webhookKeysUrl, secret } = caller;
    if (!webhookKeysUrl && !secret) return { problem: 'Set WEBHOOK_KEYS_URL (madAuth 0.7.5 or newer), WEBHOOK_SECRET or MADAUTH_ROLE_ARN: nothing checks the calls.' };
    if (webhookKeysUrl && !isHttps(webhookKeysUrl)) {
      return { problem: `WEBHOOK_KEYS_URL must be https, e.g. https://example.com/.well-known/webhook-keys.json, but is "${webhookKeysUrl}".` };
    }
    return signatureGate({ webhookKeysUrl, secret, fetch: fetchImpl });
  }
  const role = roleOf(ROLE_ARN, caller.madauthRoleArn);
  return role
    ? { role, arn: caller.madauthRoleArn }
    : { problem: `MADAUTH_ROLE_ARN must be a role's ARN, e.g. arn:aws:iam::123456789012:role/madauth-server, but is "${caller.madauthRoleArn}".` };
}

type IamRequestContext = Partial<Pick<LambdaFunctionURLEventWithIAMAuthorizer['requestContext'], 'authorizer'>>;

/** The caller AWS checked at a Function URL with AWS_IAM auth (`requestContext.authorizer.iam`); undefined without one. */
function iamCallerOf(event: LambdaFunctionURLEvent): { userArn: string } | undefined {
  const iam = (event.requestContext as IamRequestContext | undefined)?.authorizer?.iam;
  return iam ? { userArn: typeof iam.userArn === 'string' ? iam.userArn : '' } : undefined;
}

/** Whether a call is madAuth's; if not, the answer and what the log says. */
async function checkCaller(gate: Gate, event: LambdaFunctionURLEvent, body: string): Promise<{ ok: true } | { ok: false; status: 401 | 403 | 500 | 503; log: string }> {
  if ('role' in gate) {
    const iam = iamCallerOf(event);
    if (!iam) {
      return { ok: false, status: 401, log: 'Rejected a call without AWS IAM authentication: with MADAUTH_ROLE_ARN, the Function URL must have AWS_IAM auth.' };
    }
    const caller = roleOf(ASSUMED_ROLE_ARN, iam.userArn);
    if (!caller || !sameRole(caller, gate.role)) {
      return { ok: false, status: 403, log: `Rejected a call of ${iam.userArn || 'an unknown caller'}: only madAuth's role ${gate.arn} (MADAUTH_ROLE_ARN) may call.` };
    }
    return { ok: true };
  }
  return checkSignature(gate, event.headers, body);
}

export function createMailer(options: MailerOptions) {
  const gate = gateOf(options, options.fetch);
  return async (event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> => {
    // Verify the raw body exactly as it arrived: re-serialized JSON would not match the signature.
    const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
    const check = await checkCaller(gate, event, body);
    if (!check.ok) {
      (check.status >= 500 ? console.error : console.warn)(check.log);
      return { statusCode: check.status };
    }
    const call = parseCall(body);
    if (!call) return { statusCode: 400 };
    const { sns } = options;
    if (call.type === 'sms.send_code' && !sns) {
      console.error('An SMS code arrived, but SMS sending is not set up: deploy with SendSms=true, or take sms.send_code (sms.code before madAuth 0.5) out of the madAuth server\'s WEBHOOK_EVENTS.');
      return { statusCode: 400 };
    }

    const message = messageOf(call);
    // Other calls (the sign-up check, events) are not this function's business: an empty 2xx allows them.
    if (message.kind === 'none') return { statusCode: 204 };
    if (message.kind === 'unsendable') {
      console.error(message.log);
      return { statusCode: 400 };
    }
    // Without SNS, an SMS code was refused above.
    if (message.kind === 'sms') return sns ? sendSms(sns, options.smsSenderId, message.sms) : { statusCode: 400 };

    const { mail } = message;
    try {
      await options.ses.send(
        new SendEmailCommand({
          FromEmailAddress: options.from,
          Destination: { ToAddresses: [mail.to] },
          Content: {
            Simple: {
              Subject: { Data: mail.subject, Charset: 'UTF-8' },
              Body: { Text: { Data: mail.text, Charset: 'UTF-8' }, Html: { Data: mail.html, Charset: 'UTF-8' } },
            },
          },
          ConfigurationSetName: options.configurationSet,
        }),
      );
    } catch (e) {
      // Not 2xx: madAuth then tells the user that e-mails can't be sent right now.
      console.error(`SES did not accept "${mail.subject}" to ${mail.to}:`, e);
      return { statusCode: 502 };
    }
    return { statusCode: 200 };
  };
}

/** Hands an SMS code to SNS as a transactional message; 200 once SNS accepted it. */
async function sendSms(sns: Pick<SNSClient, 'send'>, senderId: string | undefined, { to, text }: Sms): Promise<LambdaFunctionURLResult> {
  try {
    await sns.send(
      new PublishCommand({
        PhoneNumber: to,
        Message: text,
        MessageAttributes: {
          // A one-time code must arrive now, not be held back by a spending cap on promotional messages.
          'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' },
          ...(senderId ? { 'AWS.SNS.SMS.SenderID': { DataType: 'String', StringValue: senderId } } : {}),
        },
      }),
    );
  } catch (e) {
    // Not 2xx: madAuth then tells the user that the SMS can't be sent right now.
    console.error(`SNS did not accept the SMS to ${to}:`, e);
    return { statusCode: 502 };
  }
  return { statusCode: 200 };
}

/**
 * Who may call, from MADAUTH_ROLE_ARN, or from WEBHOOK_KEYS_URL and WEBHOOK_SECRET (either or both). The role with
 * either of the others is refused: they would only be in the way.
 */
export function callerFromEnv(env: Record<string, string | undefined>): Caller | { problem: string } {
  const roleArn = env.MADAUTH_ROLE_ARN?.trim();
  const secret = env.WEBHOOK_SECRET?.trim() || undefined;
  const webhookKeysUrl = env.WEBHOOK_KEYS_URL?.trim() || undefined;
  const others = [webhookKeysUrl && 'WEBHOOK_KEYS_URL', secret && 'WEBHOOK_SECRET'].filter((name): name is string => !!name);
  if (roleArn && others.length) {
    return {
      problem: `Both MADAUTH_ROLE_ARN and ${others.join(' and ')} are set: with MADAUTH_ROLE_ARN, AWS checks the caller and no signature is checked. Remove ${others.join(' and ')}.`,
    };
  }
  if (roleArn) return { madauthRoleArn: roleArn };
  if (webhookKeysUrl) return { webhookKeysUrl, secret };
  if (secret) return { secret };
  return { problem: 'Set WEBHOOK_KEYS_URL (madAuth 0.7.5 or newer), WEBHOOK_SECRET or MADAUTH_ROLE_ARN: nothing checks the calls.' };
}

const caller = callerFromEnv(process.env);

export const handler =
  'problem' in caller
    ? async (): Promise<LambdaFunctionURLResult> => {
        console.error(caller.problem);
        return { statusCode: 500 };
      }
    : createMailer({
        ...caller,
        from: process.env.MAIL_FROM ?? '',
        configurationSet: process.env.SES_CONFIGURATION_SET || undefined,
        ses: new SESv2Client({}),
        sns: process.env.SEND_SMS === 'true' ? new SNSClient({}) : undefined,
        smsSenderId: process.env.SMS_SENDER_ID || undefined,
      });
