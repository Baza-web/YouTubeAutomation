# Which businesses may use the Content Engine

The owner keeps one list of clients over all systems in Baza ERP (Platform
Admin → Clients). When this app is connected to it, a business that is switched
off there cannot use the Content Engine.

- **Asked** at sign-in (only after a right password) and on every click of a
  signed-in business or its staff. An answer is kept for five minutes, so
  switching a business off takes effect within about five minutes.
- **Never asked** about the owner: the admin sign-in and the owner's own
  business always work.
- **No answer changes nothing.** If the ERP is down or slow (three seconds), the
  last answer stands and it is asked again after 30 seconds. A business never
  asked about is let in. The last answer lives in memory, so while the ERP is
  down a freshly started server lets everybody in.
- **Nothing is deleted**, and scheduled work is not stopped: posts already
  approved still go out, and the daily jobs still run for a business that is
  switched off. Pause its brands as well if that matters.

## Turning it on

Off until both settings are there (Vercel → Project → Settings → Environment
Variables, then redeploy):

| Setting | Value |
|---|---|
| `PLATFORM_ACCESS_URL` | `https://operation.baza-boutique.com` |
| `PLATFORM_ACCESS_KEY` | the key made in the ERP under Clients → Content Engine (shown once) |

A business appears in the ERP by its id here with its name beside it, the first
time someone there signs in. To turn it off, remove either setting and redeploy.
