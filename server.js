import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import OpenAI from 'openai';

const app = express();
const port = process.env.PORT || 3000;
const graph = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v22.0'}`;

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'change-this-before-deploying',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' }
}));
app.use(express.static('public'));

const required = ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI', 'META_VERIFY_TOKEN'];
function configMissing() { return required.filter(k => !process.env[k]); }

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
  if (missing.length) return res.status(400).send(`Configure these environment variables first: ${missing.join(', ')}`);
  const state = cryptoRandom();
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
    if (!req.query.code || req.query.state !== req.session.oauthState) return res.status(400).send('Login was not completed or state did not match.');
    const tokenUrl = new URL(`${graph}/oauth/access_token`);
    tokenUrl.search = new URLSearchParams({
      client_id: process.env.META_APP_ID,
      client_secret: process.env.META_APP_SECRET,
      redirect_uri: process.env.META_REDIRECT_URI,
      code: String(req.query.code)
    });
    const tokenResponse = await fetch(tokenUrl);
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) return res.status(400).send('Meta token exchange failed. Check your Meta app settings and permissions.');
    req.session.igToken = tokenData.access_token;
    req.session.oauthState = null;
    res.redirect('/?connected=1');
  } catch (e) {
    console.error('OAuth callback error:', e.message);
    res.status(500).send('Instagram connection failed. Check server logs.');
  }
});

app.post('/api/disconnect', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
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
  if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) return res.status(200).send(challenge);
  res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
  // Acknowledge quickly; production deployments should enqueue events and use a durable token store.
  res.sendStatus(200);
  try {
    const body = req.body;
    if (body.object !== 'instagram') return;
    for (const entry of body.entry || []) {
      for (const event of entry.messaging || []) {
        const text = event.message?.text;
        const senderId = event.sender?.id;
        if (!text || !senderId || event.message?.is_echo) continue;
        console.log('Incoming Instagram DM event received. Configure a durable account-token store before enabling replies.');
      }
    }
  } catch (e) {
    console.error('Webhook processing error:', e.message);
  }
});

function cryptoRandom() {
  return [...Array(32)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
}

app.listen(port, () => console.log(`DM Pilot listening on ${port}`));
