# DM Pilot — Instagram AI Reply (starter)

This is an early development scaffold, not a production-ready Instagram automation service.

## What is included
- Mobile-friendly dashboard
- Meta OAuth login scaffold
- Webhook verification endpoint
- Session-based demo storage for instructions

## Important limitations
- No live DM auto-reply is implemented yet.
- OAuth scopes, endpoints, account discovery and webhook payloads must be checked against the current Meta Instagram API documentation and the exact account type.
- The temporary session token storage is not suitable for production. Implement encrypted persistent storage, account ownership checks, CSRF protection, rate limiting, webhook signature validation, and secure session storage before real users.
- Meta app review / business verification may be required for permissions and use beyond app-role testers.
- AI API calls cost money unless a provider offers a free allowance. Never expose provider keys in frontend code.

## Run locally
1. Copy `.env.example` to `.env` and fill credentials.
2. Run `npm install`
3. Run `npm start`
4. Open `http://localhost:3000`

## Deploy
Deploy to a Node.js host that supports HTTPS, environment variables, and persistent sessions. Set `APP_BASE_URL` and `META_REDIRECT_URI` to the exact deployed callback URL `/auth/meta/callback`.

Official Meta documentation: https://developers.facebook.com/docs/instagram-platform/
