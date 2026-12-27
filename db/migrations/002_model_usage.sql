-- Additive: one row per day, counting model calls. In Postgres and not in memory, because free hosts
-- restart sleeping apps, and an in-memory count would go back to zero each time. Safe to run again.
CREATE TABLE IF NOT EXISTS model_usage (
  day   date PRIMARY KEY,
  calls int  NOT NULL
);
