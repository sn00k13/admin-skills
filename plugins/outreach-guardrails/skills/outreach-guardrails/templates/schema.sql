-- Tables behind OutreachStore (PostgreSQL). Adapt names and the contact table to the project:
-- `contact_id` points at whatever table holds the people you message (leads, customers, members).

-- Add to the contacts table:
--   ALTER TABLE contacts ADD COLUMN marketing_opt_out boolean NOT NULL DEFAULT false;
--   ALTER TABLE contacts ADD COLUMN opt_out_at timestamptz;
--   ALTER TABLE contacts ADD COLUMN stop_code varchar(10) UNIQUE;   -- newStopCode(), created on first send

-- Opt-outs by phone/email, independent of contacts: survives deletion and re-import. Never delete
-- rows except when the person opts back in from their own link.
CREATE TABLE outreach_suppressions (
  channel     varchar(10)  NOT NULL CHECK (channel IN ('SMS', 'EMAIL')),
  key         varchar(320) NOT NULL,           -- phoneKey() (last 10 digits) or lower-cased email
  reason      varchar(200) NOT NULL,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, key)
);

CREATE TABLE outreach_broadcasts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           varchar(120) NOT NULL,
  channels       varchar(10)[] NOT NULL,
  body           text NOT NULL,
  email_subject  varchar(120),
  cta_url        text,
  status         varchar(10) NOT NULL DEFAULT 'SENDING' CHECK (status IN ('SENDING', 'SENT', 'CANCELLED')),
  created_by     varchar(64) NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  completed_at   timestamptz
);

CREATE TABLE outreach_recipients (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id  uuid NOT NULL REFERENCES outreach_broadcasts(id) ON DELETE CASCADE,
  contact_id    varchar(64) NOT NULL,
  channel       varchar(10) NOT NULL CHECK (channel IN ('SMS', 'EMAIL')),
  status        varchar(10) NOT NULL CHECK (status IN ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED')),
  error         varchar(200),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  UNIQUE (broadcast_id, contact_id, channel)    -- one message per person per channel per broadcast
);
CREATE INDEX outreach_recipients_pending ON outreach_recipients (broadcast_id, status);
CREATE INDEX outreach_recipients_recent  ON outreach_recipients (contact_id, status, sent_at);
CREATE INDEX outreach_recipients_daily   ON outreach_recipients (channel, created_at);

-- claimRecipient must be atomic:
--   UPDATE outreach_recipients SET status = 'SENDING', updated_at = now()
--   WHERE id = $1 AND status = 'PENDING';            -- claimed when 1 row was updated
