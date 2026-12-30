// Each receiver's folder stands alone, so the files that receivers share are identical copies in each of them. Edit the
// copy in the first folder named here, then run `node scripts/sync-shared.mjs`. CI runs it with --check, which changes
// nothing and fails if a copy differs.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SHARED = [
  { from: 'aws-ses-mailer', to: ['sendgrid-postmark-mailer', 'twilio-sms', 'azure-communication-services'], files: ['src/templates.ts', 'src/webhook.ts'] },
  { from: 'sendgrid-postmark-mailer', to: ['twilio-sms', 'azure-communication-services'], files: ['src/receiver.ts', 'src/receiver.test.ts'] },
  { from: 'sendgrid-postmark-mailer', to: ['twilio-sms'], files: ['src/server.ts', 'src/server.test.ts'] },
];

const path = (folder, file) => fileURLToPath(new URL(`../${folder}/${file}`, import.meta.url));
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

const outdated = SHARED.flatMap(({ from, to, files }) => files.flatMap((file) => to.map((folder) => ({ from, folder, file })))).filter(
  ({ from, folder, file }) => read(path(folder, file)) !== read(path(from, file)),
);

if (process.argv.includes('--check')) {
  outdated.forEach(({ from, folder, file }) => console.error(`${folder}/${file} differs from ${from}/${file}: edit the latter, then run node scripts/sync-shared.mjs`));
  process.exitCode = outdated.length ? 1 : 0;
} else {
  outdated.forEach(({ from, folder, file }) => {
    writeFileSync(path(folder, file), readFileSync(path(from, file)));
    console.log(`${from}/${file} -> ${folder}/${file}`);
  });
}
