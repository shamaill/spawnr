import { SmeeClient } from 'smee-client';
import { readPort } from './config.js';
import { readValue } from './webhooks/payload.js';

// GitHub cannot reach a program on your computer. It sends each event to smee.io
// instead, and this program fetches it from there. Only for local work.
const source = process.env.SMEE_URL;
if (!source) {
  throw new Error('SMEE_URL is missing. Create the GitHub App: npm run github:setup');
}

const client = new SmeeClient({
  source,
  target: `http://localhost:${String(readPort(process.env))}/api/webhooks/github`,
  logger: {
    // The normal messages contain the channel address. Everyone who knows it can
    // read the events, so it stays out of the log.
    info: () => undefined,
    error: (...details: unknown[]) => {
      console.error('Problem while forwarding events:', ...details.map(describe));
    },
  },
});

client.onopen = () => {
  console.log('Connected to smee.io. Events from GitHub now arrive here.');
};
await client.start();

function describe(detail: unknown): string {
  // A lost connection arrives as an event with a message, not as an Error.
  const message = readValue(detail, 'message');
  const text = typeof message === 'string' && message ? message : String(detail);
  return text.replaceAll(source ?? '', 'the smee.io channel');
}
