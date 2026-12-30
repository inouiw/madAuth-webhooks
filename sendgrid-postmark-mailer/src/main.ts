// A madAuth webhook receiver that sends the e-mails with SendGrid or Postmark. Settings: see README.md.
import { receiverFromEnv } from './config.js';
import { start } from './server.js';

start(receiverFromEnv(process.env), process.env);
