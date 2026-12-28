-- Five attempts with saved scratch work, measured against a 90-day period:
--   active          in progress, scratch last edited 200 days ago            -> never eligible
--   recently closed submitted 10 days ago, scratch edited 200 days ago        -> not yet
--   recently edited submitted 200 days ago, scratch edited 10 days ago        -> not yet
--   old closed      submitted 200 days ago, scratch edited 201 days ago       -> eligible
--   old expired     expired with no submission time, deadline 150 days ago    -> eligible
insert into users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'examiner@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'candidate1@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'candidate2@example.com'),
  ('00000000-0000-0000-0000-0000000000c3', 'candidate3@example.com'),
  ('00000000-0000-0000-0000-0000000000c4', 'candidate4@example.com'),
  ('00000000-0000-0000-0000-0000000000c5', 'candidate5@example.com');

insert into exams (id, owner_id, title, starts_at, ends_at, duration_minutes, total_marks) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000e1', 'Retention fixture',
   now() - interval '400 days', now() + interval '1 day', 60, 10);

insert into attempts (id, exam_id, candidate_id, status, started_at, deadline_at, submitted_at, seed, item_order, journal_genesis) values
  ('00000000-0000-0000-0000-000000000a01', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1',
   'in_progress', now() - interval '200 days', now() + interval '1 hour', null, 1, '{}', sha256('a01'::bytea)),
  ('00000000-0000-0000-0000-000000000a02', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c2',
   'submitted', now() - interval '201 days', now() - interval '10 days', now() - interval '10 days', 2, '{}', sha256('a02'::bytea)),
  ('00000000-0000-0000-0000-000000000a03', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c3',
   'submitted', now() - interval '201 days', now() - interval '200 days', now() - interval '200 days', 3, '{}', sha256('a03'::bytea)),
  ('00000000-0000-0000-0000-000000000a04', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c4',
   'submitted', now() - interval '202 days', now() - interval '200 days', now() - interval '200 days', 4, '{}', sha256('a04'::bytea)),
  ('00000000-0000-0000-0000-000000000a05', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c5',
   'expired', now() - interval '151 days', now() - interval '150 days', null, 5, '{}', sha256('a05'::bytea));

insert into attempt_scratch (attempt_id, content, updated_at) values
  ('00000000-0000-0000-0000-000000000a01', '{"text": "active"}', now() - interval '200 days'),
  ('00000000-0000-0000-0000-000000000a02', '{"text": "recently closed"}', now() - interval '200 days'),
  ('00000000-0000-0000-0000-000000000a03', '{"text": "recently edited"}', now() - interval '10 days'),
  ('00000000-0000-0000-0000-000000000a04', '{"text": "old closed"}', now() - interval '201 days'),
  ('00000000-0000-0000-0000-000000000a05', '{"text": "old expired"}', now() - interval '151 days');
