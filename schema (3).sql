-- Cyxhunter Supplier Pulse v1
-- Run in Supabase SQL Editor. Keep the service-role key server-side only.

create extension if not exists pgcrypto;

create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  business_category text,
  address text,
  email text,
  phone text,
  website text,
  contact_person text,
  contact_source_url text,
  contact_verified boolean not null default false,
  contact_verified_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists suppliers_name_address_unique
on public.suppliers (lower(business_name), lower(coalesce(address,'')));

create table if not exists public.government_awards (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid references public.suppliers(id) on delete set null,
  philgeps_award_id text unique,
  award_number text,
  project_title text,
  procuring_entity text,
  awardee_name text not null,
  contract_amount numeric,
  currency text default 'PHP',
  award_date timestamptz,
  status text,
  source_url text,
  source_name text default 'PhilGEPS',
  raw_record jsonb,
  created_at timestamptz not null default now()
);

create index if not exists awards_awardee_idx on public.government_awards (lower(awardee_name));
create index if not exists awards_title_idx on public.government_awards using gin (to_tsvector('simple', coalesce(project_title,'')));

create table if not exists public.price_references (
  id uuid primary key default gen_random_uuid(),
  item_name text not null,
  specifications text,
  unit text,
  unit_price numeric not null,
  quantity numeric,
  supplier_id uuid references public.suppliers(id) on delete set null,
  price_type text not null default 'Supplier quotation',
  source_name text,
  source_url text,
  observed_at date default current_date,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists price_references_item_idx on public.price_references using gin (to_tsvector('simple', item_name || ' ' || coalesce(specifications,'')));

create table if not exists public.search_history (
  id uuid primary key default gen_random_uuid(),
  item_name text not null,
  specifications text,
  quantity numeric,
  unit text,
  created_at timestamptz not null default now()
);

-- This application uses server-side service-role access. Do not expose that key in the browser.
