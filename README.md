# Follow-up Machine

Leads + auto email (Brevo) + auto call (Twilio) for sales follow-ups.

Demo dashboard: https://sampeterto-svg.github.io/follow-up-machine/

Do tarah se chala sakte hain:
- **Cloudflare Worker** (free, har minute check) — `cloudflare/`
- **Node server** (Render ya VPS) — `server.js`

Dono ka data aur UI same hai. UI `public/` me hai.

## Cloudflare par deploy (free)

1. Cloudflare account banao: https://dash.cloudflare.com/sign-up
2. `cloudflare/` folder me jao, phir:
   ```
   npm install
   npx wrangler login
   npx wrangler d1 create follow-up-machine
   ```
3. Jo `database_id` mile, use `cloudflare/wrangler.toml` me `database_id` ki jagah daalo.
4. Database table banao:
   ```
   npx wrangler d1 execute follow-up-machine --remote --file=schema.sql
   ```
5. Deploy:
   ```
   npx wrangler deploy
   ```
6. Khuli URL kholo. Keys app ke Settings me daalo, ya secrets se:
   ```
   npx wrangler secret put BREVO_API_KEY
   npx wrangler secret put TWILIO_ACCOUNT_SID
   npx wrangler secret put TWILIO_AUTH_TOKEN
   npx wrangler secret put TWILIO_FROM
   ```

Timer: `wrangler.toml` me cron har minute (`* * * * *`) chalta hai. Wo check karta hai ki koi email ya call due hai.

Local test:
```
cd cloudflare
npm install
npx wrangler d1 execute follow-up-machine --local --file=schema.sql
npx wrangler dev
```

## Render / VPS par deploy

```
npm install
npm start
```

Render ke liye `render.yaml` hai. Env vars: `BREVO_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`. Data `DATA_DIR` (default `./data`) me JSON ki tarah save hota hai.
