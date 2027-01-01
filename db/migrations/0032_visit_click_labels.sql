-- What was tapped, for 'click' events in the first-party visit log. Safe to re-run.
alter table attribution_events add column if not exists label text;
