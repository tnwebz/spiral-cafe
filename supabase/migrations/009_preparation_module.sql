-- Migration 009: Independent Preparation Module (Sauce Preparation & Food Preparation)
-- Completely isolated from raw ingredient inventory tables.

-- 1. Preparation Categories
create table if not exists public.preparation_categories (
  id text primary key,
  code text not null unique,
  name text not null,
  display_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_prep_cats_order on public.preparation_categories(display_order);

-- 2. Preparation Items Master (23 exact items: 11 Sauce + 12 Food)
create table if not exists public.preparation_items (
  id text primary key,
  category_id text not null references public.preparation_categories(id) on update cascade,
  item_number integer not null,
  name text not null,
  default_unit text not null default 'g',
  allowed_units jsonb not null default '["g"]'::jsonb,
  conversion_factor numeric,
  conversion_from_unit text,
  conversion_to_unit text,
  display_order integer not null default 0,
  is_active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_prep_items_cat_name
  on public.preparation_items(category_id, lower(trim(name)))
  where is_active = true;
create index if not exists idx_prep_items_cat_order
  on public.preparation_items(category_id, display_order);

-- 3. Preparation Daily Registers (One register per business date)
create table if not exists public.preparation_registers (
  id text primary key,
  date date not null unique,
  day_name text not null,
  shift text not null default 'Morning',
  head_chef text not null default '',
  status text not null default 'DRAFT' check (status in ('DRAFT', 'CLOSED', 'CORRECTED')),
  last_saved_at timestamptz,
  closed_by text,
  closed_at timestamptz,
  has_conflict boolean not null default false,
  conflict_details jsonb,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_prep_reg_date on public.preparation_registers(date);
create index if not exists idx_prep_reg_status on public.preparation_registers(status);

-- 4. Preparation Daily Register Entries
create table if not exists public.preparation_register_entries (
  id text primary key,
  register_id text not null references public.preparation_registers(id) on delete cascade,
  item_id text not null references public.preparation_items(id) on update cascade,
  category_id text not null,
  item_number integer not null default 0,
  item_name text not null,
  unit text not null default 'g',
  base_unit text,
  opening_qty numeric check (opening_qty is null or opening_qty >= 0),
  prepared_qty numeric check (prepared_qty is null or prepared_qty >= 0),
  used_qty numeric check (used_qty is null or used_qty >= 0),
  wastage_qty numeric check (wastage_qty is null or wastage_qty >= 0),
  closing_qty numeric,
  opening_base_qty numeric,
  closing_base_qty numeric,
  prepared_by text not null default '',
  checked_by text not null default '',
  is_completed boolean not null default false,
  is_confirmed_zero boolean not null default false,
  opening_source text not null default 'MANUAL',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_prep_entries_reg_item
  on public.preparation_register_entries(register_id, item_id);
create index if not exists idx_prep_entries_reg_cat
  on public.preparation_register_entries(register_id, category_id);

-- 5. Independent Preparation Audit Logs
create table if not exists public.preparation_audit_logs (
  id text primary key,
  register_id text,
  item_id text,
  action text not null,
  actor_name text not null,
  actor_role text not null,
  reason text,
  original_value jsonb,
  corrected_value jsonb,
  affected_balance_type text,
  downstream_conflicts jsonb,
  payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_prep_audit_reg on public.preparation_audit_logs(register_id);
create index if not exists idx_prep_audit_item on public.preparation_audit_logs(item_id);
create index if not exists idx_prep_audit_created on public.preparation_audit_logs(created_at desc);

-- 6. RLS Configuration (Server-only service role access, matching inventory tables)
alter table public.preparation_categories enable row level security;
alter table public.preparation_items enable row level security;
alter table public.preparation_registers enable row level security;
alter table public.preparation_register_entries enable row level security;
alter table public.preparation_audit_logs enable row level security;

-- 7. Idempotent Seed: Categories
insert into public.preparation_categories (id, code, name, display_order, is_active)
values
  ('prep_cat_sauce', 'A', 'Sauce Preparation', 1, true),
  ('prep_cat_food', 'B', 'Food Preparation', 2, true)
on conflict (id) do nothing;

-- 8. Idempotent Seed: 23 Exact Preparation Items
insert into public.preparation_items (id, category_id, item_number, name, default_unit, allowed_units, display_order, is_active)
values
  -- Section A: Sauce Preparation (11 items)
  ('prep_sauce_01', 'prep_cat_sauce', 1, 'Spiral Burger Sauce', 'g', '["g","kg"]'::jsonb, 1, true),
  ('prep_sauce_02', 'prep_cat_sauce', 2, 'Spiral Sando Sauce', 'g', '["g","kg"]'::jsonb, 2, true),
  ('prep_sauce_03', 'prep_cat_sauce', 3, 'Spiral Ranch', 'g', '["g","kg"]'::jsonb, 3, true),
  ('prep_sauce_04', 'prep_cat_sauce', 4, 'Spiral Sweet Ranch', 'g', '["g","kg"]'::jsonb, 4, true),
  ('prep_sauce_05', 'prep_cat_sauce', 5, 'Spiral Spicy Sauce', 'g', '["g","kg"]'::jsonb, 5, true),
  ('prep_sauce_06', 'prep_cat_sauce', 6, 'Korean Sauce', 'g', '["g","kg"]'::jsonb, 6, true),
  ('prep_sauce_07', 'prep_cat_sauce', 7, 'White Sauce', 'g', '["g","kg"]'::jsonb, 7, true),
  ('prep_sauce_08', 'prep_cat_sauce', 8, 'House Salsa', 'g', '["g","kg"]'::jsonb, 8, true),
  ('prep_sauce_09', 'prep_cat_sauce', 9, 'Double Cheese Sauce', 'g', '["g","kg"]'::jsonb, 9, true),
  ('prep_sauce_10', 'prep_cat_sauce', 10, 'Nachos Sauce', 'g', '["g","kg"]'::jsonb, 10, true),
  ('prep_sauce_11', 'prep_cat_sauce', 11, 'Pesto Paste', 'g', '["g","kg"]'::jsonb, 11, true),
  -- Section B: Food Preparation (12 items)
  ('prep_food_01', 'prep_cat_food', 1, 'Burgers & Sandos', 'kg', '["kg","pcs"]'::jsonb, 1, true),
  ('prep_food_02', 'prep_cat_food', 2, 'Wings', 'kg', '["kg","pcs"]'::jsonb, 2, true),
  ('prep_food_03', 'prep_cat_food', 3, 'Popcorn', 'kg', '["kg","g"]'::jsonb, 3, true),
  ('prep_food_04', 'prep_cat_food', 4, 'Smash Patty', 'pcs', '["pcs"]'::jsonb, 4, true),
  ('prep_food_05', 'prep_cat_food', 5, 'Mac and Cheese Chicken', 'portions', '["portions","g"]'::jsonb, 5, true),
  ('prep_food_06', 'prep_cat_food', 6, 'Steamed Chicken', 'kg', '["kg","g"]'::jsonb, 6, true),
  ('prep_food_07', 'prep_cat_food', 7, 'Spaghetti', 'g', '["g","kg"]'::jsonb, 7, true),
  ('prep_food_08', 'prep_cat_food', 8, 'Macaroni', 'g', '["g","kg"]'::jsonb, 8, true),
  ('prep_food_09', 'prep_cat_food', 9, 'Penne', 'g', '["g","kg"]'::jsonb, 9, true),
  ('prep_food_10', 'prep_cat_food', 10, 'Broccoli', 'g', '["g","kg"]'::jsonb, 10, true),
  ('prep_food_11', 'prep_cat_food', 11, 'Carrot', 'g', '["g","kg"]'::jsonb, 11, true),
  ('prep_food_12', 'prep_cat_food', 12, 'Corn', 'pcs', '["pcs","g"]'::jsonb, 12, true)
on conflict (id) do nothing;
