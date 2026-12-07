// Tells Discord about the bot's slash commands. Run it once, and again any
// time the commands below change.
//
//   DISCORD_TOKEN=... npm run register
//
// Add DISCORD_GUILD_ID=<your server id> to register to one server instantly.
// Without it, commands are global and can take up to an hour to show up.

const token = process.env.DISCORD_TOKEN;
// The Application ID lives in package.json ("config"). DISCORD_APPLICATION_ID overrides it.
const appId = process.env.DISCORD_APPLICATION_ID || process.env.npm_package_config_applicationId;
const guildId = process.env.DISCORD_GUILD_ID;

if (!token || !appId || appId.startsWith("PASTE")) {
  console.error("Set DISCORD_TOKEN first, and put your Application ID in package.json (config.applicationId). See the README.");
  process.exit(1);
}

const SUBCOMMAND = 1;
const STRING = 3;
const USER = 6;

const commands = [
  {
    name: "dicey",
    description: "Play Dicey, the five-dice scoring game",
    contexts: [0],
    options: [
      { name: "solo", description: "Play on your own for a high score", type: SUBCOMMAND },
      { name: "party", description: "Start a game for 2 to 6 players. Everyone plays at their own pace", type: SUBCOMMAND },
      { name: "card", description: "Show your scorecard and keep playing", type: SUBCOMMAND },
      { name: "scores", description: "Show everyone's scores in your game", type: SUBCOMMAND },
      { name: "quit", description: "Drop out of your game", type: SUBCOMMAND },
      { name: "open", description: "Open the pop-up board", type: SUBCOMMAND },
      { name: "help", description: "How to play", type: SUBCOMMAND },
    ],
  },
  {
    name: "stats",
    description: "Dicey stats: high score, average, wins and more",
    contexts: [0],
    options: [{ name: "player", description: "Whose stats. Default: yours", type: USER, required: false }],
  },
  {
    name: "leaderboard",
    description: "This server's best Dicey players",
    contexts: [0],
    options: [
      {
        name: "by",
        description: "What to rank by. Default: high score",
        type: STRING,
        required: false,
        choices: [
          { name: "High score", value: "best" },
          { name: "Average score", value: "average" },
          { name: "Party wins", value: "wins" },
        ],
      },
    ],
  },
];

const url = guildId
  ? `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`
  : `https://discord.com/api/v10/applications/${appId}/commands`;

// Turning on Activities gives the app a "Launch" command (an Entry Point).
// Discord refuses a global update that would delete it, so keep it.
if (!guildId) {
  const existing = await fetch(url, { headers: { authorization: `Bot ${token}` } });
  if (existing.ok) {
    const entry = (await existing.json()).find((c) => c.type === 4);
    if (entry) commands.push(entry);
  }
}

const res = await fetch(url, {
  method: "PUT",
  headers: { "content-type": "application/json", authorization: `Bot ${token}` },
  body: JSON.stringify(commands),
});

if (!res.ok) {
  console.error(`Discord said ${res.status}:`, await res.text());
  process.exit(1);
}

console.log(`Registered ${commands.length} commands ${guildId ? `to server ${guildId}` : "globally (can take up to an hour)"}.`);
