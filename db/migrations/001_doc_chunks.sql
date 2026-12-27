-- Additive: creates the search table for docs/ and touches nothing else. Safe to run again.
CREATE EXTENSION IF NOT EXISTS vector;

-- No tenant_id on purpose: these are shared policy docs, the same for every tenant. Never put tenant data here.
CREATE TABLE IF NOT EXISTS doc_chunks (
  id           text        PRIMARY KEY,           -- "refunds#approval-limits", also what answers cite
  doc_title    text        NOT NULL,
  section      text        NOT NULL,
  content      text        NOT NULL,
  content_hash text        NOT NULL,              -- lets re-indexing skip unchanged chunks (saves embedding quota)
  embedding    vector(768) NOT NULL,
  fts          tsvector    GENERATED ALWAYS AS (
                 setweight(to_tsvector('english', doc_title || ' ' || section), 'A') || to_tsvector('english', content)
               ) STORED
);

CREATE INDEX IF NOT EXISTS doc_chunks_fts ON doc_chunks USING gin (fts);
-- No vector index: with about 50 rows an exact scan is fast and never misses. Add HNSW at tens of thousands of rows.
