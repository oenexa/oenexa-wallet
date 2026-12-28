-- Run as the database/schema owner after provisioning a dedicated non-login role.
-- Grant membership in wallet_testnet_app to the externally provisioned login role.
DO $$ BEGIN
  IF current_database() <> 'oenexa_wallet_testnet' THEN RAISE EXCEPTION 'wrong database'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wallet_testnet_app') THEN
    RAISE EXCEPTION 'provision wallet_testnet_app role before granting';
  END IF;
END $$;
GRANT USAGE ON SCHEMA wallet_testnet TO wallet_testnet_app;
GRANT SELECT, INSERT ON wallet_testnet.network_binding, wallet_testnet.deposit_addresses, wallet_testnet.journals, wallet_testnet.postings, wallet_testnet.chain_evidence, wallet_testnet.outbox_events, wallet_testnet.withdrawals TO wallet_testnet_app;
GRANT UPDATE (state, raw_transaction, tx_hash, settlement_journal_id, actual_fee_nano, updated_at) ON wallet_testnet.withdrawals TO wallet_testnet_app;
