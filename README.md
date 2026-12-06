# GramPilot

Instagram on autopilot, to use yourself and to sell. Tell it a niche once and it:

- writes a week of reels and renders them as videos: glass-style scene cards, drifting bubbles, numbered steps and a
  comment-box ending in eight colour themes (dark and light), English voiceover (free, Piper), captions that appear
  as the words are spoken, and a music bed. Artwork is drawn in code (`lib/art.js`), video is assembled with ffmpeg
- posts one a day by itself (autopilot), or waits for a tap of approval
- ends every reel with a comment keyword and sends commenters the offer by DM
- checks likes and comments on past reels and leans next week towards the formats that worked
- runs from inside Claude: "Add custom connector" sign-in, or a key for Claude Code and Cursor

No npm packages to install. Needs Node.js 24 or newer and **ffmpeg** on the PATH (or set `FFMPEG_PATH`).

## Run it

```
node server.js
```

Open http://localhost:3000. The first run creates `.env` with fresh secrets.

## Claim your free owner account

1. Open `.env` and copy the value of `OWNER_SETUP_CODE`.
2. On the site choose **Start free**, sign up with an email listed in `OWNER_EMAILS`,
   open "I have an owner setup code" and paste the code.

Owner accounts get everything unlimited and free, including MCP, plus an **Admin** page
(customers, revenue, set a customer's plan by hand).

## Use the MCP server

Dashboard → **Connect** → **Create a key**, then:

```
claude mcp add --transport http grampilot http://localhost:3000/mcp --header "Authorization: Bearer YOUR_KEY"
```

Claude on the web or desktop (needs the app online at an https address): Customize → Connectors →
Add custom connector → paste `BASE_URL/mcp` → Connect → Allow. The Connect page has a ready prompt to paste.

Tools (19): analyze_profile, set_brand, create_reel, generate_week, set_autopilot, get_account, get_stats,
list_posts, create_post, update_post, approve_post, unapprove_post, delete_post, generate_caption,
list_rules, create_rule, set_rule_active, delete_rule, test_comment.
Free-plan users are refused; Starter, Pro and Owner are allowed.

## Plans

Edit `PLANS` in `lib/core.js`. Defaults:

- Free ($0): a week of reels is made, **1 reel can be posted, on one Instagram account, once**. No autopilot, no MCP.
- Starter ($9 / ₹499): 60 reels a month, autopilot, MCP.
- Pro ($19 / ₹1299): unlimited.

## Going live

Until these are filled in, the app runs in demo mode (a demo account that posts nowhere).

1. **Host it** somewhere that runs a server all the time and keeps a disk. The included `Dockerfile`
   works on Railway, Render, Fly.io or any VPS:
   - mount a persistent volume at `/data` (database and rendered videos live there)
   - set these variables on the host: `BASE_URL` (your https address), `APP_SECRET` (64 random characters,
     never change it later), `OWNER_EMAILS`, `OWNER_SETUP_CODE`, `META_VERIFY_TOKEN`, plus the Meta,
     payment and mail values below as you get them
   - the container listens on port 8080 and answers `/healthz`
   - **Netlify, Vercel and similar will not work**: they host pages and short functions, with no always-on
     server, no disk and no ffmpeg, and this app needs all three (daily scheduler, database, video rendering).
2. **Instagram**: at developers.facebook.com create an app with the use case
   "Manage messaging & content on Instagram" and link it to a business portfolio. New apps use
   **Unified login** (sign-in through Facebook; all calls go to graph.facebook.com). On the app's
   "API setup with Unified login" page:
   - create a configuration (Instagram account asset; permissions instagram_basic, instagram_content_publish,
     instagram_manage_comments, instagram_manage_messages) and put its id in `META_CONFIG_ID`
   - register the redirect URL `BASE_URL/auth/instagram/callback`
   - webhooks: callback `BASE_URL/webhooks/instagram`, verify token = `META_VERIFY_TOKEN`, subscribe to `comments`
   - `META_APP_ID` / `META_APP_SECRET` are the App ID and App secret from App settings > Basic
   - Until Meta approves the app (App Review, Live mode, business verification), only Instagram accounts
     added as testers can connect, and comment notifications may not be delivered.
3. **Payments** (one of):
   - Razorpay: create two monthly Plans, fill the `RAZORPAY_*` values, webhook `BASE_URL/webhooks/razorpay`
     with events subscription.activated, charged, cancelled, halted, completed.
   - Stripe: create two recurring Prices, fill the `STRIPE_*` values, webhook `BASE_URL/webhooks/stripe`
     with events checkout.session.completed and customer.subscription.deleted.
   - Before either is set up, take payment directly and switch the plan on in **Admin**.
4. **Reel scripts**: set `ANTHROPIC_API_KEY` and the scripts are written for the niche by Claude.
   Without it the app uses seven built-in starter scripts with the niche filled in, which read generic.
   Scripts written through the Claude connector (`create_reel`) need no key on the server.
5. **Videos**: rendered files are served from `BASE_URL/media/…`, which Instagram downloads when posting.
   On Linux install ffmpeg and a bold font (DejaVu Sans Bold is found automatically, or set `FONT_FILE`).

## Before you take strangers' money

Password reset: "Forgot password?" on the log-in box emails a one-hour link when `RESEND_API_KEY` and
`MAIL_FROM` are set (resend.com). Without them, make the link in **Admin → Reset link** and send it yourself;
the link for any request is also printed in the server log.

Not built yet: email verification, a privacy policy and terms page (Meta's review
requires both, plus a data-deletion path). The reels are voiced caption videos on a colour background, not filmed or AI-generated footage.
The music bed is a synthesised pad; put your own royalty-free tracks in `data/music` (on the host: `/data/music`) to use those instead.

## Files

- `server.js` routes · `lib/core.js` config, database, auth, plans · `lib/service.js` posts, rules, Instagram, scheduler
- `lib/studio.js` reel scripts, video rendering, weekly plan, autopilot, learning · `lib/oauth.js` connector sign-in
- `lib/billing.js` Razorpay and Stripe · `lib/mcp.js` MCP server · `public/` landing page and dashboard
