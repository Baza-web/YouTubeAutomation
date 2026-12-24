# One login from Baza ERP

The owner can open the Content Engine from the ERP's **SaaS Business** menu
without the admin password. The admin sign-in at `/admin/login` stays as it was
and is the way in when the ERP is down.

1. **Sign in** in the ERP's menu opens `/owner-sign-in` here. It keeps a random
   secret in a cookie for two minutes and sends the browser to the ERP with the
   secret's SHA-256.
2. The ERP checks that this is the platform owner, that their phone code was
   given at this sign-in, and that one login is on for this system. It sends the
   browser back to `/owner-sign-in/done` with a pass that works once, for 60 seconds.
3. This app's server hands the pass and the secret to the ERP with its
   connection key. Only on a yes does it start the owner's session
   (`ADMIN_EMAIL`), the same one the admin sign-in starts.

Nobody else can use it: staff and client businesses have no such link, and the
ERP refuses them. No password is sent to either side.

## Turning it on

It uses the two settings of the client list, `PLATFORM_ACCESS_URL` and
`PLATFORM_ACCESS_KEY` (docs/client-list.md); there is no new one. Once this
version is live, tick **One login for me** in the ERP under Clients → Which systems
obey this list → Content Engine. Untick it to turn it off. Replacing the
connection key stops it until the new key is here.

Whoever holds the connection key can't sign in with it: a pass also needs the
owner's signed-in browser. An owner session lasts 7 days here, and signing out
of the ERP doesn't end it.
