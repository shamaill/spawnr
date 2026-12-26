import express, { type Request, type Response, Router } from 'express';
import { parseEvent, type SpawnrEvent } from './events.js';
import { PayloadError } from './payload.js';
import { isSignedByGitHub } from './signature.js';

/** GitHub's own limit for an event. */
const MAX_BODY = '25mb';

export interface WebhookDependencies {
  secret: string;
  /** Saves the event and returns a short description of what happened. */
  handleDelivery: (deliveryId: string, event: SpawnrEvent) => Promise<string>;
}

export function createWebhookRouter(dependencies: WebhookDependencies): Router {
  const router = Router();
  // The signature belongs to the exact bytes that GitHub sent, so the body must
  // not be parsed before it is checked.
  router.post('/github', express.raw({ type: () => true, limit: MAX_BODY }), (request, response) =>
    receive(request, response, dependencies),
  );
  return router;
}

async function receive(
  request: Request,
  response: Response,
  { secret, handleDelivery }: WebhookDependencies,
): Promise<void> {
  // Without a body, Express does not create a Buffer.
  const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
  if (!isSignedByGitHub(body, request.get('X-Hub-Signature-256'), secret)) {
    console.warn('Refused an event: the signature is missing or wrong.');
    response.status(401).json({ message: 'The signature is missing or wrong.' });
    return;
  }

  const deliveryId = request.get('X-GitHub-Delivery');
  const name = request.get('X-GitHub-Event');
  if (!deliveryId || !name) {
    response.status(400).json({ message: 'X-GitHub-Delivery or X-GitHub-Event is missing.' });
    return;
  }

  let event: SpawnrEvent;
  try {
    event = parseEvent(name, JSON.parse(body.toString('utf8')));
  } catch (error) {
    if (!(error instanceof PayloadError || error instanceof SyntaxError)) {
      throw error;
    }
    console.warn(`Refused the event ${name}: ${error.message}`);
    response.status(400).json({ message: `The event is not valid: ${error.message}` });
    return;
  }

  try {
    const outcome = await handleDelivery(deliveryId, event);
    console.log(`GitHub event ${name}: ${outcome}`);
    response.json({ message: outcome });
  } catch (error) {
    // GitHub shows this answer, so the event can be sent again from there.
    console.error(`Could not save the event ${name}:`, error);
    response.status(500).json({ message: 'The event could not be saved.' });
  }
}
