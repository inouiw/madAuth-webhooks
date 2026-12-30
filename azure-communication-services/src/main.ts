// A madAuth webhook receiver as an Azure Function: sends the e-mails and SMS codes with Azure Communication Services.
import { app } from '@azure/functions';
import { receiverFromEnv } from './config.js';
import { createHandler } from './handler.js';

// Anonymous for Azure: the receiver itself checks that madAuth signed the call.
app.http('webhook', { route: 'webhook', methods: ['POST'], authLevel: 'anonymous', handler: createHandler(receiverFromEnv(process.env)) });
