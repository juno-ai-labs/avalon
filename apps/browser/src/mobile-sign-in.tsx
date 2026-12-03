import { useEffect, useState } from 'react';
import { Button, ErrorNotice, RallyMark } from '@rally/ui/components/primitives';
import { MobileAuthStartSchema, MobileAuthTicketSchema } from '@rally/contracts';
import { MOBILE_AUTH_CALLBACK, MOBILE_SIGN_IN_PATH } from '../../mobile/src/auth-contract';
import { IDENTITY_REGION } from '@rally/contracts/regions';
import { BrowserEntry } from './entry';
import { browserRequest } from './transport';

/** Hands a ticket to the app, which redeems it with the attempt's verifier. */
function openApp(ticket: { ticket: string; region: string; attemptId: string }) {
  const callback = new URL(MOBILE_AUTH_CALLBACK);
  callback.search = new URLSearchParams(ticket).toString();
  location.assign(callback.href);
}

/** Binding in the path survives Google redirects and emailed sign-in links.
 * It carries no secret and needs no shared localStorage across browser tabs. */
export function MobileSignIn() {
  const [binding] = useState(() => {
    const parts = location.pathname.slice(MOBILE_SIGN_IN_PATH.length + 1).split('/');
    return parts.length === 2 ? MobileAuthStartSchema.safeParse({ attemptId: parts[0], codeChallenge: parts[1] }) : null;
  });
  // From an unclaimed account the app asks for `#claim=1`: a first-time
  // identity is then held for this attempt. A held sign-in comes back here
  // with its ticket in the fragment (`docs/unclaimed-accounts.md`).
  const [fragment] = useState(() => {
    const read = new URLSearchParams(location.hash.slice(1));
    if (read.has('claim') || read.has('ticket')) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    return read;
  });
  const heldTicket = MobileAuthTicketSchema.safeParse(Object.fromEntries(fragment));
  useEffect(() => { if (heldTicket.success) openApp(heldTicket.data); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!binding?.success) return <main className="onboarding-shell signin-shell"><section className="signin-card"><h1>Open Rally to sign in</h1><p>This sign-in link is incomplete. Close this window and try again from the app.</p></section></main>;
  async function complete() {
    if (busy || !binding?.success) return;
    setBusy(true); setError(null);
    try { openApp(await browserRequest(IDENTITY_REGION, '/mobile/handoff', MobileAuthTicketSchema, binding.data)); }
    catch { setError('Sign-in couldn’t finish. Please try again.'); }
    finally { setBusy(false); }
  }
  if (heldTicket.success) return <main className="onboarding-shell signin-shell"><section className="signin-card">
    <RallyMark className="signin-mark" /><h1>Opening Rally…</h1>
    <Button className="button-primary signin-button" onClick={() => openApp(heldTicket.data)}>Open Rally</Button>
  </section></main>;
  return <BrowserEntry claim={fragment.get('claim') ? binding.data : undefined} onMobileTicket={openApp} renderAuthenticated={(session, signOut) => <main className="onboarding-shell signin-shell entry">
    <section className="signin-card entry-card" aria-busy={busy}>
      <RallyMark className="signin-mark" />
      <h1>Continue to Rally</h1>
      <p className="signed-in-identity">Signed in as {session.user.email}</p>
      {fragment.get('claim') && <p className="entry-lead">What you made in the app before signing in moves to this account, in its Personal organization. Pins don’t move.</p>}
      <Button className="button-primary signin-button" disabled={busy} onClick={() => { void complete(); }}>{busy ? 'Opening Rally…' : 'Continue to Rally'}</Button>
      <button className="text-button onboarding-signout" disabled={busy} onClick={signOut}>Use another account</button>
      {error && <ErrorNotice>{error}</ErrorNotice>}
    </section>
  </main>} />;
}
