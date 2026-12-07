# Dicey

A five-dice scoring game for your Discord server. Roll five dice up to three times a turn, hold the ones you want, and fill all 13 boxes on your scorecard for the highest score.

- **Solo**: play for a high score.
- **Party**: 2 to 6 players. Everyone plays their own scorecard at their own pace, so nobody waits on a slow player. When everyone's card is full, the highest total wins.
- **Play in chat**: your scorecard shows as a picture with buttons to hold dice and roll, and a menu to pick the box to score in. It's private to you, so the channel stays clean.
- **Pop-up board**: press **Open board** (or `/dicey open`) and a full game table opens right inside Discord. Tap dice to hold them, roll with a little tumble, and tap a box to score. Party games show everyone's cards live.
- **Stats**: `/stats` and `/leaderboard` track high scores, averages, party wins, Diceys (five of a kind) and upper bonuses.

Dice rolls use your server's secure random number generator, a fresh roll every time. The bot runs on Cloudflare Workers and stores games in Cloudflare D1. Both are free for a bot this size.

## How to play

Each turn, roll five dice up to three times. Between rolls, tap dice to **hold** them, then roll the rest again. When you're happy (or out of rolls), score the dice in one open box. Every box is used once, so after 13 turns your card is full.

| Box | Scores |
| --- | --- |
| Ones to Sixes | The total of that number (three 4s in Fours = 12) |
| Upper bonus | **+35** if Ones to Sixes add up to 63 or more |
| Three of a Kind | Total of all five dice, if at least three match |
| Four of a Kind | Total of all five dice, if at least four match |
| Full House | **25** for three of one number and two of another |
| Small Straight | **30** for four in a row (like 2-3-4-5) |
| Large Straight | **40** for five in a row |
| Dicey | **50** for five of a kind |
| Chance | Total of all five dice, anything goes |
| Dicey bonus | **+100** for each extra five of a kind after scoring 50 in Dicey |

**Extra five of a kinds (the joker rule).** Once your Dicey box is filled, another five of a kind must go in the matching upper box (five 4s go in Fours) if it's open. If that's taken, you can put it in any open lower box at full points: Full House 25, Small Straight 30, Large Straight 40. If those are full too, you take a zero in an open upper box. You get the +100 bonus only if you scored 50 in Dicey (not if you scratched it with a 0).

If your dice don't fit a box, they score 0 there. Sometimes taking a zero is the smart move.

## Commands

| Command | What it does |
| --- | --- |
| `/dicey solo` | Start a solo game. Your card shows up privately |
| `/dicey party` | Start a party. Others press **Join**, then you press **Start** |
| `/dicey card` | Show your card again (if you lost it, or after closing Discord) |
| `/dicey scores` | Post everyone's scores in your game |
| `/dicey quit` | Drop your game. A solo game is called off; in a party, the others keep playing |
| `/dicey open` | Open the pop-up board |
| `/dicey help` | How to play |
| `/stats` | Your games, high score, average, party wins, Diceys and upper bonus rate. Add `player:` for someone else |
| `/leaderboard` | This server's top players. `by:` high score (default), average score (5+ games), or party wins |

### How games work

- Each person can have **one game per channel**.
- Your card (picture and buttons) is private, so only you see it. The channel only sees the fun parts: someone rolling a Dicey, someone finishing, and party results.
- In a party, press **My card** under the "Dicey party is on" message to get your card. Take your time; the game ends when everyone's card is full.
- Leaving a party early (or quitting a solo game) doesn't count in your stats. If everyone else has finished, the game ends right away.
- Lobbies nobody starts close after a day. A game nobody has rolled in for a week ends: anyone who finished gets their score, anyone who didn't counts as having left.
- Party ties share the win.

---

## Setup

This takes about 25 minutes. It's the same steps as Gambit, with new names. You'll copy a few values between Discord, Cloudflare and your terminal, so keep a notes file open.

### What you need

- A **Discord** server where you can add apps.
- A free **Cloudflare** account (the same one as Wordy and Gambit is fine).
- **Node.js** 20 or newer, and **Git**.

### Step 1: Download the code

```powershell
cd $HOME
git clone https://github.com/EngineeringDevNerd/dicey-discord-bot.git
cd dicey-discord-bot
npm install
```

Run every command from here on inside this `dicey-discord-bot` folder.

### Step 2: Create the Discord app

1. Go to https://discord.com/developers/applications and click **New Application**. Name it "Dicey" and create it.
2. On **General Information**, copy the **Application ID** and the **Public Key** into your notes.
3. In **Bot**, click **Reset Token** and copy the token. Treat it like a password and never commit it.
4. In **Installation**: make sure **Guild Install** is checked. Under **Default Install Settings → Guild Install**, add the scopes `applications.commands` and `bot`. Under **Permissions**, pick **View Channels**, **Send Messages** and **Attach Files**. Click **Save Changes**, and copy the **Install Link**.
5. On **OAuth2**, click **Reset Secret** and copy the **Client Secret**. Under **Redirects**, add `https://127.0.0.1` and save (Discord requires one redirect, even though the board doesn't use it).

### Step 3: Put your Application ID in the code

Open `wrangler.toml` and `package.json` and replace both `PASTE_YOUR_APPLICATION_ID` with your **Application ID** (keep the quotes).

### Step 4: Log in to Cloudflare and create the database

```powershell
npx wrangler login
npx wrangler d1 create dicey
```

Copy the `database_id` it prints into `wrangler.toml` (replace `PASTE_YOUR_DATABASE_ID`, keep the quotes). If Wrangler offers to add the database to your config for you, say **No**. Then commit your changes so later pulls don't conflict:

```powershell
git commit -am "Use my app and database"
npm run db:migrate
```

### Step 5: Deploy and add the secrets

```powershell
npm run deploy
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
```

Copy the web address `npm run deploy` prints (like `https://dicey-discord-bot.your-name.workers.dev`). Each `secret put` asks for a value: paste the **Public Key**, then the **Client Secret**, then the **bot token**.

The bot token stays stored in Cloudflare (encrypted, and only the bot can read it), so things you do on the pop-up board can be announced in the channel. If you reset the token later, run the last command again with the new one.

### Step 6: Connect Discord to the bot

1. In the Developer Portal's **General Information**, paste the web address into **Interactions Endpoint URL** and click **Save Changes**.
2. In the left menu click **Activities → URL Mappings**. Set the **Root Mapping** (prefix `/`) target to the web address **without** `https://`, like `dicey-discord-bot.your-name.workers.dev`. Save.
3. Go to **Activities → Settings**, turn on **Enable Activities**, and save.

### Step 7: Invite the bot, then add the slash commands

Open the **Install Link** in your browser, pick your server, and click **Authorize**.

Then register the commands (in PowerShell, with your bot token and server ID):

```powershell
$env:DISCORD_TOKEN="your-bot-token"; $env:DISCORD_GUILD_ID="your-server-id"; npm run register
```

You should see `Registered 3 commands to server ...`. (To get your server ID: Discord **User Settings → Advanced → Developer Mode**, then right-click the server icon → **Copy Server ID**.)

### Step 8: Play

Type `/dicey solo` and press **Roll**. Or press **Open board** and play on the pop-up board. The first time you open it, Discord asks you to authorize Dicey. Click **Authorize**.

**Who can open the board:** until Discord verifies an app, its Activity only opens for the app's owner and its **App Testers** (Developer Portal → **App Testers**, invite your friends there), in servers with fewer than 25 members. Everyone else can still play the whole game with the slash commands and buttons.

## Updating the bot

```powershell
git pull
npm install
npm run db:migrate
npm run deploy
```

If an update changes the commands, run the Step 7 register command again too (with `DISCORD_GUILD_ID` set, since a server copy of the commands overrides the global one). The pull request will say when.

## Troubleshooting

- **Discord won't save the Interactions Endpoint URL**: check that you deployed and ran `npx wrangler secret put DISCORD_PUBLIC_KEY` with the **Public Key**, not the token.
- **Commands don't show up**: register again with `DISCORD_GUILD_ID` set, then fully restart Discord.
- **"The application did not respond"**: run `npx wrangler tail` and try again to see the error. "no such table" means you need `npm run db:migrate`.
- **The board says "Open Dicey's board from Discord"**: you opened the bot's address in a normal browser. The board only works inside Discord.
- **The board shows "Couldn't sign in" or "isn't set up yet"**: check the client secret (Step 5) and the `https://127.0.0.1` redirect (Step 2.5).
- **"Open board" does nothing or shows an error**: Activities aren't turned on, or the URL mapping is wrong (Step 6). Or the person isn't an App Tester (Step 8).
- **Things done on the board aren't announced in the channel**: the bot token secret is missing or was reset (Step 5), or the bot lacks Send Messages in that channel. `npx wrangler tail` shows which.
- **I lost my card**: private messages disappear when you restart Discord. Use `/dicey card` to get it back.

## How it works

Discord sends each slash command and button press to the Worker's web address. The Worker checks Discord's signature, reads and updates the game in D1, and replies with your scorecard as a picture. The pop-up board is a web page served by the same Worker; it talks to `/api/` and refreshes every 2 seconds. A timer once an hour closes stale lobbies and games.

```
src/
  index.ts      Receives requests from Discord and the board; the hourly timer
  rules.ts      Boxes, scoring, the joker rule, rolling (shared with the board)
  game.ts       Starting, joining, rolling, holding, scoring, quitting, finishing
  handlers.ts   What each command, button and menu does; your private card
  activity.ts   The board's server side: sign-in, game state, actions
  image.ts      Draws the scorecard picture
  png.ts        A small PNG encoder
  art.ts        Pre-drawn letters and dice for the picture (generated)
  db.ts         Database reads and writes
  discord.ts    Small helpers for Discord's API
  respond.ts    Makes sure Discord always gets an answer within 3 seconds
activity/
  main.ts       The pop-up board (built into public/app.js)
public/         The board's page
scripts/
  register-commands.mjs   Registers the slash commands with Discord
  make-art.py             Redraws the letters and dice (art.ts), only to change their look
migrations/     Database tables (npm run db:migrate)
```

## Developing locally

```powershell
npm test            # run the tests
npm run typecheck   # check types
```

To try the board in a normal browser, create a `.dev.vars` file with `DEV_LOGIN=1` and `DISCORD_PUBLIC_KEY=00`, run `npm run db:migrate:local` and `npm run dev`, then open `http://localhost:8787/?user=1&name=Me&guild=g&channel=c`. Never set `DEV_LOGIN` on Cloudflare.

## Credits

- Letters drawn from the DejaVu Sans font.
- Dicey is an original game in the classic five-dice family. It isn't affiliated with any commercial dice game.
