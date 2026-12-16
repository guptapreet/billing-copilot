-- Billing Copilot schema. Mirrors the billing platform (Stripe + UPI, multi-tenant).
-- Rules: every business table has tenant_id; money is integer paise (never floats).

DROP TABLE IF EXISTS refunds, payments, invoices, subscriptions, customers, plans, tenants CASCADE;

CREATE TABLE tenants (
  id   bigint PRIMARY KEY,
  name text   NOT NULL
);

CREATE TABLE plans (
  id           bigint  PRIMARY KEY,
  tenant_id    bigint  NOT NULL REFERENCES tenants(id),
  name         text    NOT NULL,
  interval     text    NOT NULL CHECK (interval IN ('month', 'year')),
  amount_paise bigint  NOT NULL CHECK (amount_paise >= 0),
  currency     text    NOT NULL DEFAULT 'INR',
  is_custom    boolean NOT NULL DEFAULT false
);

CREATE TABLE customers (
  id         bigint      PRIMARY KEY,
  tenant_id  bigint      NOT NULL REFERENCES tenants(id),
  name       text        NOT NULL,
  email      text        NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE subscriptions (
  id                 bigint      PRIMARY KEY,
  tenant_id          bigint      NOT NULL REFERENCES tenants(id),
  customer_id        bigint      NOT NULL REFERENCES customers(id),
  plan_id            bigint      NOT NULL REFERENCES plans(id),
  status             text        NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  trial_ends_at      timestamptz,
  current_period_end timestamptz,
  canceled_at        timestamptz
);

CREATE TABLE invoices (
  id              bigint      PRIMARY KEY,
  tenant_id       bigint      NOT NULL REFERENCES tenants(id),
  subscription_id bigint      NOT NULL REFERENCES subscriptions(id),
  amount_paise    bigint      NOT NULL CHECK (amount_paise >= 0),
  status          text        NOT NULL CHECK (status IN ('open', 'paid', 'void')),
  due_at          timestamptz NOT NULL,
  paid_at         timestamptz
);

CREATE TABLE payments (
  id           bigint      PRIMARY KEY,
  tenant_id    bigint      NOT NULL REFERENCES tenants(id),
  invoice_id   bigint      NOT NULL REFERENCES invoices(id),
  method       text        NOT NULL CHECK (method IN ('card', 'upi')),
  status       text        NOT NULL CHECK (status IN ('succeeded', 'failed', 'refunded')),
  amount_paise bigint      NOT NULL CHECK (amount_paise >= 0),
  failure_code text,
  attempt_no   int         NOT NULL CHECK (attempt_no >= 1),
  created_at   timestamptz NOT NULL
);

CREATE TABLE refunds (
  id           bigint      PRIMARY KEY,
  tenant_id    bigint      NOT NULL REFERENCES tenants(id),
  payment_id   bigint      NOT NULL REFERENCES payments(id),
  amount_paise bigint      NOT NULL CHECK (amount_paise > 0),
  reason       text        NOT NULL,
  created_at   timestamptz NOT NULL
);

-- Every tool query filters by tenant first, so tenant_id leads each index.
CREATE INDEX ON customers     (tenant_id);
CREATE INDEX ON subscriptions (tenant_id, status);
CREATE INDEX ON invoices      (tenant_id, due_at);
CREATE INDEX ON payments      (tenant_id, status, created_at);
CREATE INDEX ON refunds       (tenant_id, created_at);
