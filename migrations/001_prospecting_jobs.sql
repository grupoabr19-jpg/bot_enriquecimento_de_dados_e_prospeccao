create table if not exists prospecting_jobs (
  id uuid primary key,
  stage text not null check (stage in ('completo', 'descoberta', 'importacao', 'comercial')),
  batch_size integer not null check (batch_size > 0 and batch_size <= 500),
  status text not null default 'queued' check (status in ('queued', 'claimed', 'running', 'succeeded', 'failed')),
  attempt integer not null default 0,
  worker text,
  started_at timestamptz,
  finished_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists prospecting_jobs_queue_idx
  on prospecting_jobs (status, created_at);

create unique index if not exists prospecting_jobs_active_idx
  on prospecting_jobs ((status))
  where status in ('claimed', 'running');
