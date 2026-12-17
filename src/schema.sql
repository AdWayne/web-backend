CREATE TABLE IF NOT EXISTS users (
    id            serial PRIMARY KEY,
    login         text NOT NULL UNIQUE,
    name          text NOT NULL,
    phone         text NOT NULL,
    salt          text NOT NULL,
    password_hash text NOT NULL,
    is_operator   boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS tokens (
    token_hash text PRIMARY KEY,
    user_id    integer NOT NULL REFERENCES users ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    number        serial,
    user_id       integer NOT NULL REFERENCES users,
    created_at    timestamptz NOT NULL DEFAULT now(),
    status        text NOT NULL,
    delivery_type text NOT NULL CHECK (delivery_type IN ('standard', 'express')),
    priority      smallint NOT NULL,
    deadline      timestamptz NOT NULL,
    address       text NOT NULL,
    phone         text NOT NULL,
    items         jsonb NOT NULL,
    delivery_cost numeric(12,2) NOT NULL,
    total         numeric(14,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS delivery_history (
    id       serial PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
    date     timestamptz NOT NULL DEFAULT now(),
    status   text NOT NULL,
    comment  text NOT NULL
);

-- Роль курьера и курьер заказа: добавляются и в уже работающую базу.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_courier boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_id integer REFERENCES users;
