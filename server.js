import 'dotenv/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import session from 'express-session';

const app = express();
const port = process.env.PORT || 3000;
const graph = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v22.0'}`;

if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be set in production.');
}

app.set('trust proxy', 1);
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buffer) => { req.rawBody = Buffer.from(buffer); }
}));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(session({
  name: 'dm_pilot.sid',
  secret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 12 * 60 * 60 * 1000
  }
}));
app.use(express.static('public'));

const required = ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI', 'META_VERIFY_TOKEN'];
function configMissing() {
  return required.filter((key) => !process.env[key]);
}

function validWebhookSignature(req) {
  const secret = process.env.META_APP_SECRET;
  const header = req.get('x-hub-signature-256') || '';
  if (!secret || !req.rawBody || !/^sha256=[a-f0-9]{64}$/i.test(header)) return false;

  const received = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(req.rawBody).digest();
  return received.length === expected.length && timingSafeEqual(received, expected);
}

app.get('/api/status', (req, res) => {
  res.json({
    connected: Boolean(req.session.igToken),
    username: req.session.igUsername || null,
    configured: configMissing().length === 0,
    missing: configMissing()
  });
});

app.get('/auth/meta', (req, res) => {
  const missing = configMissing();
  if (missing.length) {
    return res.status(400).send(`Configure these environment variables first: ${missing.join(', ')}`);
  }

  const state = randomBytes(32).toString('hex');
  req.session.oauthState = state;
  const params = new URLSearchParams({
    client_id: process.env.META_APP_ID,
    redirect_uri: process.env.META_REDIRECT_URI,
    state,
    response_type: 'code',
    scope: 'instagram_business_basic,instagram_business_manage_messages'
  });
  res.redirect(`https://www.facebook.com/${process.env.META_GRAPH_VERSION || 'v22.0'}/dialog/oauth?${params}`);
});

app.get('/auth/meta/callback', async (req, res) => {
  try {
    const expectedState = req.session.oauthState;
    req.session.oauthState = null;
    if (!req.query.code || !expectedState || req.query.state !== expectedState) {
      return res.status(400).send('Login was not completed or state did not match.');
    }

    const tokenUrl = new URL(`${graph}/oauth/access_token`);
    tokenUrl.search = new URLSearchParams({
      client_id: process.env.META_APP_ID,
      client_secret: process.env.META_APP_SECRET,
      redirect_uri: process.env.META_REDIRECT_URI,
      code: String(req.query.code)
    });
    const tokenResponse = await fetch(tokenUrl);
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error('Meta token exchange failed:', tokenData.error?.type || 'unknown error');
      return res.status(400).send('Meta token exchange failed. Check your Meta app settings and permissions.');
    }

    req.session.igToken = tokenData.access_token;
    res.redirect('/?connected=1');
  } catch (error) {
    console.error('OAuth callback error:', error.message);
    res.status(500).send('Instagram connection failed. Check server logs.');
  }
});

app.post('/api/disconnect', (req, res) => {
  req.session.destroy((error) => {
    if (error) return res.status(500).json({ ok: false });
    res.clearCookie('dm_pilot.sid');
    res.json({ ok: true });
  });
});

app.post('/api/instructions', (req, res) => {
  const value = String(req.body.instructions || '').slice(0, 6000);
  req.session.instructions = value;
  res.json({ ok: true });
});

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN && challenge) {
    return res.status(200).send(String(challenge));
  }
  res.sendStatus(403);
});

app.post('/webhook', (req, res) => {
  if (!validWebhookSignature(req)) {
    return res.sendStatus(403);
  }

  // Acknowledge verified events quickly. Message processing is intentionally
  // not enabled until a persistent account/token store and deduplication queue exist.
  res.sendStatus(200);
  const body = req.body;
  if (body?.object !== 'instagram') return;

  for (const entry of body.entry || []) {
    for (const event of entry.messaging || []) {
      if (event.message?.is_echo) continue;
      if (event.message?.text && event.sender?.id) {
        console.log('Verified incoming Instagram DM event received.');
      }
    }
  }
});

app.listen(port, () => console.log(`DM Pilot listening on ${port}`));
