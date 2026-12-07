-- A game: one player (solo) or a party of 2 to 6 who each fill their own card.
CREATE TABLE games (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  mode TEXT NOT NULL,            -- 'solo' | 'party'
  status TEXT NOT NULL,          -- 'lobby' | 'active' | 'finished' | 'cancelled'
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX games_channel ON games (channel_id, status);
CREATE INDEX games_status ON games (status, updated_at);

-- Each player's dice and scorecard.
CREATE TABLE players (
  game_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  seat INTEGER NOT NULL,
  dice TEXT NOT NULL DEFAULT '00000',   -- five digits, 0 = not rolled yet this turn
  held TEXT NOT NULL DEFAULT '00000',   -- five 0/1 flags
  rolls INTEGER NOT NULL DEFAULT 0,     -- rolls used this turn
  card TEXT NOT NULL,                   -- JSON: box -> points or null
  dicey_bonus INTEGER NOT NULL DEFAULT 0, -- number of +100 bonuses
  status TEXT NOT NULL DEFAULT 'playing', -- 'playing' | 'done' | 'quit'
  finished_at INTEGER,
  version INTEGER NOT NULL DEFAULT 0,   -- bumped on every change, so two quick presses can't both apply
  PRIMARY KEY (game_id, user_id)
);
CREATE INDEX players_user ON players (user_id, status);

-- One row per player per finished game, for /stats and /leaderboard.
CREATE TABLE results (
  game_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,           -- 'solo' | 'party'
  score INTEGER NOT NULL,
  place INTEGER,                -- party only: 1 = won (ties share a place)
  players INTEGER NOT NULL,     -- how many finished the game
  diceys INTEGER NOT NULL,      -- five of a kinds scored for points (50 or +100)
  upper_bonus INTEGER NOT NULL, -- 1 if they got the +35
  ended_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, user_id)
);
CREATE INDEX results_guild ON results (guild_id, user_id);
