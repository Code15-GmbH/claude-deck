#!/usr/bin/env node
// Logs in to Ring once and keeps the token for the bridge (~/.claude-deck/ring.json, chmod 600).
// Email, password and the 2FA code are asked here and are not stored; the token is not printed.
//
//   npm run ring:login
import { RingRestClient } from 'ring-client-api/rest-client';
import { requestHiddenInput, requestInput } from 'ring-client-api/util';
import { saveToken, TOKEN } from './bridge.mjs';

const email = await requestInput('Ring E-Mail: ');
const password = await requestHiddenInput('Ring Passwort: ');
const client = new RingRestClient({ email, password, controlCenterDisplayName: 'Claude Deck' });
const with2fa = async () => {
  const code = await requestInput('2FA-Code: ');
  try { return await client.getAuth(code); } catch { console.log('Der Code stimmt nicht. Noch einmal.'); return with2fa(); }
};
const auth = await client.getCurrentAuth().catch((e) => {
  if (client.promptFor2fa) { console.log(client.promptFor2fa); return with2fa(); }
  console.error(`Anmeldung fehlgeschlagen: ${e?.message || e}`);
  process.exit(1);
});
saveToken(auth.refresh_token);
console.log(`\nAngemeldet. Token liegt in ${TOKEN}. Die Ring-Brücke startet in wenigen Sekunden von selbst.`);
process.exit(0);
