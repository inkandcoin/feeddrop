-- Split read clients/tokens from push clients; keep plaintext token for tokenized feed URLs.
ALTER TABLE tokens ADD COLUMN kind TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE tokens ADD COLUMN secret TEXT NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN kind TEXT NOT NULL DEFAULT 'push';
CREATE INDEX IF NOT EXISTS idx_tokens_kind ON tokens(kind);
CREATE INDEX IF NOT EXISTS idx_clients_kind ON clients(kind);
