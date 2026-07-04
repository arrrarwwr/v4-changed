# Options Edge Scanner v4 — Fixed Vercel API

Upload all files to GitHub, import on Vercel, then add:

MARKETDATA_TOKEN = your_marketdata_token

Required structure:

index.html
package.json
vercel.json
README.md
api/_shared.js
api/health.js
api/scan.js
api/ai-search.js
api/best-for-thesis.js
api/iv-anomalies.js

After adding MARKETDATA_TOKEN, redeploy.
Test:
https://your-site.vercel.app/api/health
