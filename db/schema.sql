-- Every statement is idempotent: setup runs on each deploy.

create table if not exists users (
  id            uuid primary key,
  email         text unique,              -- null for demo and eval users
  password_hash text,                     -- scrypt; null for demo and eval users
  name          text not null,
  address       text not null,
  city          text not null,
  lat           double precision not null,
  lng           double precision not null,
  diet          text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens     text[] not null default '{}',
  budget        integer check (budget > 0),
  created_at    timestamptz not null default now()
);

-- Session cookies and MCP bearer tokens. Only the SHA-256 of a token is stored.
create table if not exists tokens (
  token_hash text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  kind       text not null check (kind in ('session','mcp')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists tokens_user_idx on tokens(user_id);

create table if not exists restaurants (
  id          text primary key,
  name        text not null,
  city        text not null,
  cuisine     text not null,
  description text not null,              -- untrusted vendor text: never sent to a model
  lat         double precision not null,
  lng         double precision not null,
  rating      double precision not null,
  open_hours  text not null,
  is_open     boolean not null,
  price_band  integer not null
);
create index if not exists restaurants_city_idx on restaurants(city);

create table if not exists dishes (
  id            text primary key,
  restaurant_id text not null references restaurants(id),
  name          text not null,
  veg_type      text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null,
  spice_level   integer not null,
  allergens     text[] not null,
  price         integer not null check (price > 0),
  prep_minutes  integer not null,
  rating        double precision not null
);
create index if not exists dishes_restaurant_idx on dishes(restaurant_id);

-- One cart per user. avoid_allergens, diet and max_total hold what the user said
-- for this order; they add to the profile's rules and can never relax them.
create table if not exists carts (
  user_id         uuid primary key references users(id) on delete cascade,
  restaurant_id   text references restaurants(id),
  avoid_allergens text[] not null default '{}',
  diet            text,
  max_total       integer
);

create table if not exists cart_items (
  user_id  uuid not null references carts(user_id) on delete cascade,
  dish_id  text not null references dishes(id),
  quantity integer not null check (quantity between 1 and 50),
  position bigserial,
  primary key (user_id, dish_id)
);

create table if not exists orders (
  id            text primary key,
  user_id       uuid not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  total         integer not null,
  address       text not null,
  eta_minutes   integer not null,
  placed_at     timestamptz not null default now(),
  cancelled_at  timestamptz
);
create index if not exists orders_user_idx on orders(user_id, placed_at desc);

create table if not exists order_items (
  order_id   text not null references orders(id) on delete cascade,
  dish_id    text not null references dishes(id),
  name       text not null,               -- name and price as they were at purchase
  unit_price integer not null,
  quantity   integer not null,
  primary key (order_id, dish_id)
);

-- Issued by preview_order, consumed once by place_order.
create table if not exists confirmations (
  id         text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  cart_hash  text not null,               -- fingerprint of exactly what was previewed
  stage      integer not null default 1,  -- 2 = the extra "are you sure" was shown
  expires_at timestamptz not null,
  used_at    timestamptz,
  order_id   text references orders(id)
);
create index if not exists confirmations_user_idx on confirmations(user_id);

create table if not exists conversations (
  user_id    uuid primary key references users(id) on delete cascade,
  turns      jsonb not null default '[]',
  state      jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists rate_limits (
  bucket   text primary key,
  count    integer not null,
  reset_at timestamptz not null
);
