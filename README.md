# Follow-up Machine

Leads + auto email (Brevo) + auto call (Twilio) for sales follow-ups.

Demo dashboard: https://sampeterto-svg.github.io/follow-up-machine/

## Local run

```
npm install
npm start
```

Open http://localhost:3000 and add Brevo / Twilio keys in Settings.

## 24x7 deploy (Render)

1. Render.com pe account banao.
2. **New → Blueprint** chuno, repo `sampeterto-svg/follow-up-machine` connect karo.
3. Render `render.yaml` padh kar service bana dega.
4. Env vars daalo: `BREVO_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` (ya baad me app ke Settings me).
5. Deploy ke baad milne wale URL par app chalega. `DATA_DIR=/var/data` disk par leads save rehte hain.

Note: Render ka Starter plan ($7/mo) chahiye, kyunki disk aur 24x7 chalne ke liye paid plan hai. Free plan sleep ho jaata hai, tab scheduler ruk jaata hai.
