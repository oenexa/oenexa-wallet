-- Dedicated, isolated testnet database ONLY. No production migration or balance import.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'oenexa_wallet_testnet' THEN RAISE EXCEPTION 'wrong database'; END IF;
END $$;
CREATE SCHEMA wallet_testnet;
REVOKE ALL ON SCHEMA wallet_testnet FROM PUBLIC;

CREATE TABLE wallet_testnet.network_binding (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  genesis_hash text NOT NULL CHECK (genesis_hash ~ '^[0-9a-f]{64}$'),
  signer_address text NOT NULL CHECK (signer_address ~ '^[0-9a-f]{64}$'),
  signer_key_uri text NOT NULL CHECK (length(signer_key_uri) BETWEEN 1 AND 512),
  created_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE wallet_testnet.deposit_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 128),
  address text NOT NULL UNIQUE CHECK (address ~ '^[0-9a-f]{64}$'),
  key_uri text NOT NULL CHECK (length(key_uri) BETWEEN 1 AND 512),
  public_key bytea NOT NULL CHECK (octet_length(public_key) = 1952),
  created_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE wallet_testnet.journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_id text NOT NULL UNIQUE CHECK (length(reference_id) BETWEEN 1 AND 256),
  kind text NOT NULL CHECK (kind IN ('DEPOSIT','HOLD','SETTLE')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  created_in_xact xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE wallet_testnet.postings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id uuid NOT NULL REFERENCES wallet_testnet.journals(id),
  account_code text NOT NULL CHECK (account_code IN ('RESERVE','AVAILABLE','HELD')),
  owner_id text NOT NULL CHECK (length(owner_id) <= 128),
  direction text NOT NULL CHECK (direction IN ('DEBIT','CREDIT')),
  amount_nano numeric NOT NULL CHECK (amount_nano > 0 AND amount_nano = trunc(amount_nano) AND amount_nano <= 18446744073709551615),
  CHECK ((account_code = 'RESERVE' AND owner_id = '') OR (account_code <> 'RESERVE' AND owner_id <> '')),
  created_at timestamptz NOT NULL DEFAULT current_timestamp
);
CREATE INDEX postings_journal_idx ON wallet_testnet.postings(journal_id);
CREATE INDEX postings_balance_idx ON wallet_testnet.postings(owner_id, account_code);

CREATE TABLE wallet_testnet.withdrawals (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 128),
  signer_address text NOT NULL CHECK (signer_address ~ '^[0-9a-f]{64}$'),
  destination text NOT NULL CHECK (destination ~ '^[0-9a-f]{64}$' AND destination <> signer_address),
  amount_nano numeric NOT NULL CHECK (amount_nano > 0 AND amount_nano = trunc(amount_nano) AND amount_nano <= 18446744073709551615),
  fee_cap_nano numeric NOT NULL CHECK (fee_cap_nano > 0 AND fee_cap_nano = trunc(fee_cap_nano) AND amount_nano + fee_cap_nano <= 18446744073709551615),
  approval_digest text NOT NULL UNIQUE CHECK (approval_digest ~ '^[0-9a-f]{64}$'),
  nonce numeric NOT NULL CHECK (nonce >= 0 AND nonce = trunc(nonce) AND nonce <= 18446744073709551615),
  signer_public_key bytea NOT NULL CHECK (octet_length(signer_public_key) = 1952),
  gas_price_nano numeric NOT NULL CHECK (gas_price_nano > 0 AND gas_price_nano = trunc(gas_price_nano) AND gas_price_nano * 21 = fee_cap_nano),
  timestamp_ns numeric NOT NULL CHECK (timestamp_ns > 0 AND timestamp_ns = trunc(timestamp_ns) AND timestamp_ns <= 9223372036854775807),
  approval_expires_at timestamptz NOT NULL,
  raw_transaction bytea CHECK (octet_length(raw_transaction) BETWEEN 5200 AND 6000),
  tx_hash text UNIQUE CHECK (tx_hash ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('PREPARED','SIGNED','BROADCAST','SETTLED')),
  CHECK ((state = 'PREPARED') = (raw_transaction IS NULL AND tx_hash IS NULL)),
  CHECK ((raw_transaction IS NULL) = (tx_hash IS NULL)),
  hold_journal_id uuid NOT NULL REFERENCES wallet_testnet.journals(id),
  settlement_journal_id uuid REFERENCES wallet_testnet.journals(id),
  actual_fee_nano numeric CHECK (actual_fee_nano >= 0 AND actual_fee_nano = trunc(actual_fee_nano) AND actual_fee_nano <= fee_cap_nano),
  CHECK ((state = 'SETTLED') = (settlement_journal_id IS NOT NULL AND actual_fee_nano IS NOT NULL)),
  UNIQUE (signer_address, nonce),
  created_at timestamptz NOT NULL DEFAULT current_timestamp,
  updated_at timestamptz NOT NULL DEFAULT current_timestamp
);
CREATE INDEX withdrawals_hold_journal_idx ON wallet_testnet.withdrawals(hold_journal_id);
CREATE INDEX withdrawals_settlement_journal_idx ON wallet_testnet.withdrawals(settlement_journal_id);

CREATE TABLE wallet_testnet.chain_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_hash text NOT NULL UNIQUE CHECK (tx_hash ~ '^[0-9a-f]{64}$'),
  block_hash text NOT NULL CHECK (block_hash ~ '^[0-9a-f]{64}$'),
  block_height numeric NOT NULL CHECK (block_height >= 0 AND block_height = trunc(block_height)),
  confirmations integer NOT NULL CHECK (confirmations >= 1),
  sender text NOT NULL CHECK (sender ~ '^[0-9a-f]{64}$'),
  recipient text NOT NULL CHECK (recipient ~ '^[0-9a-f]{64}$'),
  amount_nano numeric NOT NULL CHECK (amount_nano > 0 AND amount_nano = trunc(amount_nano) AND amount_nano <= 18446744073709551615),
  journal_id uuid NOT NULL UNIQUE REFERENCES wallet_testnet.journals(id),
  kind text NOT NULL CHECK (kind IN ('DEPOSIT','SETTLE')),
  created_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE wallet_testnet.outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id uuid NOT NULL UNIQUE REFERENCES wallet_testnet.journals(id),
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT current_timestamp
);

-- Defense in depth: no edits/deletion of journal, postings, evidence, outbox or address assignments.
CREATE FUNCTION wallet_testnet.reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only record' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER binding_immutable BEFORE UPDATE OR DELETE ON wallet_testnet.network_binding FOR EACH ROW EXECUTE FUNCTION wallet_testnet.reject_mutation();
CREATE TRIGGER journals_immutable BEFORE UPDATE OR DELETE ON wallet_testnet.journals FOR EACH ROW EXECUTE FUNCTION wallet_testnet.reject_mutation();
CREATE TRIGGER postings_immutable BEFORE UPDATE OR DELETE ON wallet_testnet.postings FOR EACH ROW EXECUTE FUNCTION wallet_testnet.reject_mutation();
CREATE TRIGGER evidence_immutable BEFORE UPDATE OR DELETE ON wallet_testnet.chain_evidence FOR EACH ROW EXECUTE FUNCTION wallet_testnet.reject_mutation();
CREATE TRIGGER outbox_immutable BEFORE UPDATE OR DELETE ON wallet_testnet.outbox_events FOR EACH ROW EXECUTE FUNCTION wallet_testnet.reject_mutation();
CREATE TRIGGER address_immutable BEFORE UPDATE OR DELETE ON wallet_testnet.deposit_addresses FOR EACH ROW EXECUTE FUNCTION wallet_testnet.reject_mutation();

-- Only the journal creation transaction can append postings, even if a later
-- request attempts to add another balanced set to an existing journal.
CREATE FUNCTION wallet_testnet.posting_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(79460520,2);
  IF NOT EXISTS (SELECT 1 FROM wallet_testnet.journals WHERE id=NEW.journal_id AND created_in_xact=pg_current_xact_id()) THEN
    RAISE EXCEPTION 'journal already committed' USING ERRCODE='integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER posting_insert_guard BEFORE INSERT ON wallet_testnet.postings FOR EACH ROW EXECUTE FUNCTION wallet_testnet.posting_insert_guard();

-- Deferred integrity checks allow a journal and its postings to be inserted atomically.
CREATE FUNCTION wallet_testnet.check_balanced_journal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; posting_count bigint; net numeric;
BEGIN
  IF TG_TABLE_NAME = 'journals' THEN target := NEW.id; ELSE target := NEW.journal_id; END IF;
  SELECT count(*), coalesce(sum(CASE WHEN direction = 'DEBIT' THEN amount_nano ELSE -amount_nano END),0)
    INTO posting_count,net FROM wallet_testnet.postings WHERE journal_id = target;
  IF posting_count < 2 OR net <> 0 THEN
    RAISE EXCEPTION 'unbalanced journal' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_TABLE_NAME = 'postings' THEN
    IF (SELECT coalesce(sum(CASE WHEN direction = (CASE WHEN NEW.account_code='RESERVE' THEN 'DEBIT' ELSE 'CREDIT' END)
      THEN amount_nano ELSE -amount_nano END),0) FROM wallet_testnet.postings WHERE owner_id=NEW.owner_id AND account_code=NEW.account_code) < 0 THEN
      RAISE EXCEPTION 'negative ledger balance' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journals_balanced AFTER INSERT ON wallet_testnet.journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_testnet.check_balanced_journal();
CREATE CONSTRAINT TRIGGER postings_balanced AFTER INSERT ON wallet_testnet.postings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_testnet.check_balanced_journal();
CREATE FUNCTION wallet_testnet.withdrawal_transition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'PREPARED' AND NEW.state = 'SIGNED' THEN RETURN NEW; END IF;
  IF OLD.raw_transaction IS DISTINCT FROM NEW.raw_transaction OR OLD.tx_hash IS DISTINCT FROM NEW.tx_hash THEN
    RAISE EXCEPTION 'signed transaction is immutable';
  END IF;
  IF OLD.state = 'SIGNED' AND NEW.state IN ('BROADCAST','SETTLED') THEN RETURN NEW; END IF;
  IF OLD.state = 'BROADCAST' AND NEW.state = 'SETTLED' THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'invalid withdrawal transition';
END $$;
CREATE TRIGGER withdrawal_transition BEFORE UPDATE ON wallet_testnet.withdrawals FOR EACH ROW EXECUTE FUNCTION wallet_testnet.withdrawal_transition_guard();
CREATE TRIGGER withdrawal_no_delete BEFORE DELETE ON wallet_testnet.withdrawals FOR EACH ROW EXECUTE FUNCTION wallet_testnet.reject_mutation();
COMMIT;
