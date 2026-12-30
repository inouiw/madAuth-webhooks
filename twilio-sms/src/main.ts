// A madAuth webhook receiver that sends the SMS codes with Twilio and passes the other calls on. Settings: see README.md.
import { receiverFromEnv } from './config.js';
import { start } from './server.js';

start(receiverFromEnv(process.env), process.env);
