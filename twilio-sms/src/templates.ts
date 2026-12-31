// The e-mails and SMS madAuth asks for, as plain text and HTML. Edit the wording here, or use `locale` to translate.

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A 6-digit code as it is shown: `513 416`. */
const spaceCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

function render(opts: { to: string; subject: string; intro: string; link: string; action: string; code?: string; outro: string }): Mail {
  const spacedCode = opts.code ? spaceCode(opts.code) : undefined;
  const text = [
    opts.intro,
    '',
    `${opts.action}: ${opts.link}`,
    ...(spacedCode ? ['', `Or enter this code: ${spacedCode}`] : []),
    '',
    opts.outro,
  ].join('\n');
  const html = `<!doctype html>
<html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<p>${escapeHtml(opts.intro)}</p>
<p><a href="${escapeHtml(opts.link)}" style="display:inline-block;padding:10px 18px;background:#2563eb;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(opts.action)}</a></p>
${spacedCode ? `<p>Or enter this code:</p><p style="font-size:24px;font-weight:600;letter-spacing:4px">${escapeHtml(spacedCode)}</p>` : ''}
<p style="color:#555">${escapeHtml(opts.outro)}</p>
</body></html>`;
  return { to: opts.to, subject: opts.subject, text, html };
}

export function verifyEmailMail(to: string, site: string, link: string, code: string): Mail {
  return render({
    to,
    subject: `Confirm your e-mail address for ${site}`,
    intro: `Please confirm your e-mail address to finish creating your account on ${site}.`,
    action: 'Confirm e-mail address',
    link,
    code,
    outro: 'The link and the code are valid for 24 hours. If you did not create an account, ignore this e-mail.',
  });
}

export function resetPasswordMail(to: string, site: string, link: string, code: string): Mail {
  return render({
    to,
    subject: `Reset your password for ${site}`,
    intro: `Someone asked to reset the password of your account on ${site}.`,
    action: 'Choose a new password',
    link,
    code,
    outro: 'The link and the code are valid for 30 minutes. If you did not ask for this, ignore this e-mail; your password stays the same.',
  });
}

/** The sign-in e-mail of the passwordless e-mail link: the link signs in, the code too. */
export function signInMail(to: string, site: string, link: string, code: string): Mail {
  return render({
    to,
    subject: `Sign in to ${site}`,
    intro: `Use this link to sign in to ${site}. If you read this on another device, enter the code instead.`,
    action: `Sign in to ${site}`,
    link,
    code,
    outro: 'The link and the code are valid for 15 minutes and work once. If you did not ask to sign in, ignore this e-mail; nobody can sign in without it.',
  });
}

/** To the new address a user asked for (madAuth 0.7.14 or newer): the link and the code make it theirs. */
export function emailChangeMail(to: string, site: string, link: string, code: string): Mail {
  return render({
    to,
    subject: `Confirm your new e-mail address for ${site}`,
    intro: `You asked to use this address for your account on ${site}. Use this link to confirm it, or enter the code where you asked.`,
    action: 'Confirm this address',
    link,
    code,
    outro: 'The link and the code are valid for 24 hours and work once. If you did not ask for this, ignore this e-mail; your address stays as it is.',
  });
}

/** To a user's former address once they changed it. It does not name the new one: this inbox may be a stranger's now. */
export function emailChangedMail(to: string, site: string, link: string): Mail {
  return render({
    to,
    subject: `Your e-mail address for ${site} was changed`,
    intro: `The account on ${site} that used this address now uses another one. This address no longer signs in to it.`,
    action: `Go to ${site}`,
    link,
    outro: `If you did not change it, contact ${site} at once.`,
  });
}

/** A point in time for a reader whose time zone is unknown, e.g. `31 December 2026 at 14:05 UTC`; `unknown` without one. */
const utcTime = (time: unknown, language: 'en' | 'de'): string =>
  typeof time === 'number' && Number.isFinite(time)
    ? `${new Intl.DateTimeFormat(language === 'de' ? 'de' : 'en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(time)} UTC`
    : language === 'de'
      ? 'unbekannt'
      : 'unknown';

/**
 * To a user as whom someone of the site's staff uses the app (madAuth 0.7.17 or newer), before they start. It doesn't
 * name that person. `reason` is what they wrote for the user, if anything. In German for a German `locale`.
 */
export function impersonatedMail(to: string, site: string, options: { reason?: string; startedAt?: number; expiresAt?: number; locale?: string }): Mail {
  const { reason, startedAt, expiresAt, locale } = options;
  const language = /^de\b/i.test(locale ?? '') ? 'de' : 'en';
  const [start, end] = [utcTime(startedAt, language), utcTime(expiresAt, language)];
  const mail =
    language === 'de'
      ? {
          subject: `Der Support greift auf Ihr Konto bei ${site} zu`,
          intro: `Eine dazu berechtigte Person von ${site} verwendet die App in Ihrem Namen, z. B. um Ihnen bei einem Problem zu helfen. Sie sieht, was Sie sehen. Ihr Passwort, Ihre E-Mail-Adresse und Ihre Anmeldemethoden kann sie nicht ändern.`,
          facts: [...(reason ? [`Grund: ${reason}`] : []), `Beginn: ${start}`, `Ende: spätestens ${end}`],
          outro: `Sie können den Zugriff in Ihrem Konto in der Liste Ihrer Sitzungen beenden, falls ${site} sie anzeigt. Wenn Sie damit nicht gerechnet haben, wenden Sie sich an ${site}.`,
        }
      : {
          subject: `Support access to your account on ${site}`,
          intro: `An authorized person at ${site} is using the app as you, e.g. to help you with a problem. They see what you see. They can't change your password, your e-mail address or how you sign in.`,
          facts: [...(reason ? [`Reason: ${reason}`] : []), `Start: ${start}`, `End: ${end} at the latest`],
          outro: `You can end the access in the list of your sessions in your account, if ${site} shows it. If you did not expect this, contact ${site}.`,
        };
  return {
    to,
    subject: mail.subject,
    text: [mail.intro, '', ...mail.facts, '', mail.outro].join('\n'),
    html: `<!doctype html>
<html lang="${language}"><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<p>${escapeHtml(mail.intro)}</p>
<p>${mail.facts.map(escapeHtml).join('<br>')}</p>
<p style="color:#555">${escapeHtml(mail.outro)}</p>
</body></html>`,
  };
}

/**
 * What to tell a user about one of their sign-in methods, by madAuth's method id: its button on the sign-in
 * page, or else what to do there. A quoted button is spelled exactly as the madAuth dialog's English label
 * (packages/web/src/strings.ts of madAuth: `methods`, and `signInWithPasskey` for the passkey button). An
 * unknown id is named as it is.
 */
function describeMethod(method: string): { name: string; label: string } & ({ button: string } | { action: string }) {
  if (method === 'google') return { name: 'Google', label: 'your Google account', button: 'Continue with Google' };
  if (method === 'github') return { name: 'GitHub', label: 'your GitHub account', button: 'Continue with GitHub' };
  if (method === 'email-link') return { name: 'an e-mail link', label: 'a link sent to this address', action: 'Choose "Email link" on the sign-in page.' };
  if (method === 'authenticator') return { name: 'an authenticator app', label: 'a code from your authenticator app', action: 'Choose "Authenticator app" on the sign-in page.' };
  if (method === 'passkey') return { name: 'a passkey', label: 'a passkey', button: 'Sign in with a passkey' };
  if (method === 'password') return { name: 'a password', label: 'a password', action: 'Enter this address and your password on the sign-in page; "Forgot password?" there sets a new one.' };
  return { name: method, label: method, action: `Sign in with ${method} on the sign-in page.` };
}

/**
 * How a user without a password signs in, from madAuth's `methods` (e.g. `["google"]`), for the e-mails
 * that say so. Null if the methods are unknown (an older madAuth) or include a password.
 */
function passwordlessHint(methods: string[]): { names: string; labels: string; actions: string } | null {
  return !methods.length || methods.includes('password') ? null : describeMethods(methods);
}

/** The names of the methods (e.g. `["google", "passkey"]`), and what to do with each on the sign-in page. */
function describeMethods(methods: string[]): { names: string; labels: string; actions: string } {
  // `totp` is the authenticator app's id before madAuth 0.6.
  const described = [...new Set(methods.map((method) => (method === 'totp' ? 'authenticator' : method)))].map(describeMethod);
  // The buttons share one sentence, in the place of the first one, so the actions keep the order of the methods.
  const buttons = described.flatMap((d) => ('button' in d ? [`"${d.button}"`] : []));
  const actions = described.flatMap((d, i) =>
    'action' in d ? [d.action] : described.findIndex((e) => 'button' in e) === i ? [`Use ${buttons.join(' or ')} on the sign-in page.`] : [],
  );
  return {
    names: described.map((d) => d.name).join(' or '),
    labels: described.map((d) => d.label).join(' or '),
    actions: actions.join(' '),
  };
}

/** `methods` is how the user signs in, as madAuth sends it (e.g. `["google"]`); a user without a password is sent there. */
export function alreadyRegisteredMail(to: string, site: string, link: string, methods: string[] = []): Mail {
  const hint = passwordlessHint(methods);
  return render({
    to,
    subject: `You already have an account on ${site}`,
    intro: `Someone tried to create an account on ${site} with this e-mail address, but you already have one.`,
    action: `Sign in to ${site}`,
    link,
    outro: hint
      ? `Your account has no password: it signs in with ${hint.labels}. ${hint.actions} If this was not you, ignore this e-mail.`
      : 'If you forgot your password, use "Forgot password?" when signing in. If this was not you, ignore this e-mail.',
  });
}

/**
 * The SMS with a code, short enough for one message segment. `purpose` is what the code is for, as madAuth sends it:
 * `setup` (confirming a new number), `signin` (the second step of a sign-in) or `approve` (a change to the number).
 */
export function smsText(site: string, code: string, purpose: string | undefined): string {
  const what = purpose === 'setup' ? 'to confirm your phone number' : purpose === 'approve' ? 'to change your phone number' : 'to sign in';
  return `${spaceCode(code)} is your code ${what} for ${site}. It is valid for 10 minutes.`;
}

/**
 * The sign-in hint for an address that has an account: someone who couldn't sign in asked how it signs in.
 * `methods` is how, as madAuth sends it (e.g. `["passkey"]`); empty when no method of theirs signs in right now.
 */
export function signInHintMail(to: string, site: string, link: string, methods: string[] = []): Mail {
  const hint = methods.length ? describeMethods(methods) : null;
  return render({
    to,
    subject: `How you sign in to ${site}`,
    intro: `Someone, probably you, asked how this e-mail address signs in to ${site}. It has an account${hint ? `, which signs in with ${hint.labels}.` : '.'}`,
    action: `Sign in to ${site}`,
    link,
    outro: `${hint ? `${hint.actions} ` : ''}If this was not you, ignore this e-mail.`,
  });
}

/** The sign-in hint for an address nobody signs in with: it may be a stranger's, so it says little and asks nothing. */
export function noAccountMail(to: string, site: string, link: string): Mail {
  return render({
    to,
    subject: `No account on ${site} for this e-mail address`,
    intro: `Someone, probably you, tried to sign in to ${site} with this e-mail address. There is no account for it. If you have an account there, it uses another address.`,
    action: `Go to ${site}`,
    link,
    outro: 'If this was not you, ignore this e-mail: nothing was created.',
  });
}

/** "Forgot password?" for a user without a password: madAuth sends no reset, the user is told how they sign in. */
export function noPasswordMail(to: string, site: string, link: string, methods: string[] = []): Mail {
  const hint = passwordlessHint(methods);
  return render({
    to,
    subject: hint ? `You sign in to ${site} with ${hint.names}` : `Your account on ${site} has no password`,
    intro: `You asked to reset your password on ${site}, but your account has no password${hint ? `: it signs in with ${hint.labels}.` : '.'}`,
    action: `Sign in to ${site}`,
    link,
    outro: `${hint ? `${hint.actions} ` : ''}If this was not you, ignore this e-mail.`,
  });
}
