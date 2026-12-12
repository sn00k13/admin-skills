// The opt-out link: GET /stop/:code shows a page, POST /stop/:code acts on it.
//
// Why not opt out on GET: email security scanners and link previews open every link in a message.
// If GET unsubscribed, people would be opted out without clicking anything. Email clients that
// support one-click unsubscribe (RFC 8058) POST to the List-Unsubscribe URL with the body
// "List-Unsubscribe=One-Click"; that is handled by the same POST.
//
// Public, no sign-in (the code is the credential). Rate-limit it. Mount it on the site whose
// domain is in OutreachConfig.optOutBaseUrl, e.g. app.use('/stop', express.urlencoded({ extended: false }), stopRouter(store)).
import { Router, type Request, type Response } from 'express';
import { isStopCode, optIn, optOut, type OutreachStore } from './outreach';

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;line-height:1.5;color:#222}
button{font:inherit;padding:12px 20px;border-radius:8px;border:1px solid #222;background:#222;color:#fff;cursor:pointer;min-height:44px}
button.secondary{background:#fff;color:#222}</style></head><body>${body}</body></html>`;

export const stopRouter = (store: OutreachStore, brand: string) => {
  const router = Router();

  const resolve = async (req: Request) => (isStopCode(req.params.code) ? store.contactIdForStopCode(req.params.code) : null);
  const notFound = (res: Response) =>
    res.status(404).send(page('Link not recognised', '<h1>Link not recognised</h1><p>This opt-out link is not valid. If you keep getting messages, reply to one of them and we will remove you.</p>'));

  router.get('/:code', async (req, res) => {
    const id = await resolve(req);
    if (!id) return notFound(res);
    const contact = await store.getContact(id);
    if (contact?.optedOut) {
      return res.send(page('You are unsubscribed', `<h1>You are unsubscribed</h1><p>${brand} will not send you marketing messages.</p>
<form method="post"><input type="hidden" name="action" value="resubscribe"><button class="secondary">I changed my mind, subscribe me again</button></form>`));
    }
    return res.send(page('Stop messages', `<h1>Stop messages from ${brand}?</h1><p>We will stop sending you marketing texts and emails.</p>
<form method="post"><input type="hidden" name="action" value="stop"><button>Stop messages</button></form>`));
  });

  router.post('/:code', async (req, res) => {
    const id = await resolve(req);
    if (!id) return notFound(res);
    // One-click (RFC 8058) posts "List-Unsubscribe=One-Click" and expects a 2xx, no page.
    if (req.body?.['List-Unsubscribe'] === 'One-Click') {
      await optOut(store, id, 'One-click unsubscribe');
      return res.status(200).end();
    }
    if (req.body?.action === 'resubscribe') {
      await optIn(store, id); // only ever from the person's own link
      return res.send(page('Subscribed', `<h1>You are subscribed again</h1><p>Thanks. You can unsubscribe any time from the link in our messages.</p>`));
    }
    await optOut(store, id, 'Used the opt-out link');
    return res.send(page('You are unsubscribed', `<h1>You are unsubscribed</h1><p>${brand} will not send you marketing messages again.</p>`));
  });

  return router;
};
