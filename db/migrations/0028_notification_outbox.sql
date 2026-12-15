-- notification_outbox existed in db/schema.ts and production but had no migration,
-- so a fresh database broke the admin Overview and WhatsApp messages pages.
-- Safe to re-run: every statement is guarded.
create table if not exists notification_outbox (
  id uuid primary key default gen_random_uuid(),
  order_id integer references orders(id) on delete cascade,
  recipient_role text not null,
  recipient_phone text,
  template_name text not null,
  template_params jsonb not null default '{"params": []}'::jsonb,
  channel text not null default 'whatsapp',
  status text not null default 'pending',
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists idx_notification_outbox_status_next on notification_outbox(status, next_attempt_at);
create index if not exists idx_notification_outbox_order on notification_outbox(order_id);
alter table notification_outbox enable row level security;
