CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username varchar(24) NOT NULL UNIQUE,
  email varchar(254) NOT NULL UNIQUE,
  password_hash text NOT NULL,
  avatar_url text,
  last_seen timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(60) NOT NULL,
  description varchar(240) NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('PUBLIC', 'PRIVATE', 'DM')),
  dm_a uuid REFERENCES users,
  dm_b uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dm_a, dm_b),
  CHECK ((kind = 'DM' AND dm_a IS NOT NULL AND dm_b IS NOT NULL AND dm_a < dm_b)
    OR (kind <> 'DM' AND dm_a IS NULL AND dm_b IS NULL))
);

CREATE TABLE room_members (
  room_id uuid NOT NULL REFERENCES rooms ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('OWNER', 'MEMBER')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX room_members_user_id_idx ON room_members (user_id, room_id);
CREATE UNIQUE INDEX room_members_owner_idx ON room_members (room_id) WHERE role = 'OWNER';

CREATE TABLE messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES rooms ON DELETE CASCADE,
  sender_id uuid REFERENCES users ON DELETE SET NULL,
  client_id uuid,
  content varchar(2000) NOT NULL,
  type text NOT NULL CHECK (type IN ('TEXT', 'IMAGE', 'SYSTEM')),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  UNIQUE (room_id, sender_id, client_id)
);
CREATE INDEX messages_room_created_idx ON messages (room_id, created_at DESC);
CREATE INDEX messages_room_cursor_idx ON messages (room_id, id DESC);
