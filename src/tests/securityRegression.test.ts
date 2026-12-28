import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { parseAmount } from '../domain/amount.js';
import { createWalletServices } from '../application/createWalletServices.js';
import { createWalletServer } from '../http/createWalletServer.js';
import { PostQuantumAuthorization, approvalPayload } from '../security/PostQuantumAuthorization.js';
import { MpcVaultService } from '../service/MpcVaultService.js';
import { ProofOfReservesService } from '../service/ProofOfReservesService.js';
import { WithdrawalGateService } from '../service/WithdrawalGateService.js';

describe('Financial invariants and security boundaries', () => {
  it.each(['NaN', 'Infinity', '1abc', '1e3', '-1', '0', '0.000000001', ' 1', '1\n', '01'])('rejects invalid amount %s', value => {
    expect(() => parseAmount(value)).toThrow();
  });

  it('uses shared exact balances and protects journals from mutation', () => {
    const { wallet, ledger, txStateMachine: txs } = createWalletServices();
    const { account } = wallet.createAccount('alice');
    const j = ledger.processDeposit({ txHash: 'seed', userId: 'alice', asset: 'BTC', amount: '0.30000001' });
    j.postings[1].amount = '999';
    expect(wallet.getBalance(account.id, 'BTC').available).toBe('0.30000001');
    const tx = txs.createTransaction({ idempotencyKey: 'one', userId: 'alice', type: 'WITHDRAWAL', asset: 'BTC', amount: '0.2', fee: '0.1' });
    expect(wallet.getBalance(account.id, 'BTC')).toMatchObject({ available: '0.00000001', locked: '0.30000000', total: '0.30000001' });
    expect(ledger.getTotalClientLiabilityUnits('BTC')).toBe(30000001n);
    expect(() => txs.createTransaction({ idempotencyKey: 'two', userId: 'alice', type: 'WITHDRAWAL', asset: 'BTC', amount: '0.00000002' })).toThrow(/Insufficient/);
    tx.amount = '99';
    txs.cancelTransaction(tx.id, 'alice');
    expect(wallet.getBalance(account.id, 'BTC').available).toBe('0.30000001');
    expect(() => txs.failTransaction(tx.id, 'replay')).toThrow(/Invalid state/);
    expect(ledger.getLockedUnits('alice', 'BTC')).toBe(0n);
  });

  it('rejects conflicting idempotency and premature completion', () => {
    const { ledger, txStateMachine: txs } = createWalletServices();
    ledger.processDeposit({ txHash: 'deposit', userId: 'alice', asset: 'BTC', amount: '5' });
    expect(() => ledger.processDeposit({ txHash: 'deposit', userId: 'bob', asset: 'BTC', amount: '5' })).toThrow(/Idempotency conflict/);
    const p = { idempotencyKey: 'one', userId: 'alice', type: 'WITHDRAWAL' as const, asset: 'BTC' as const, amount: '2', fee: '0.5' };
    const tx = txs.createTransaction(p);
    expect(txs.createTransaction(p).id).toBe(tx.id);
    expect(() => txs.createTransaction({ ...p, amount: '3' })).toThrow(/Idempotency conflict/);
    txs.transitionToPending(tx.id);
    expect(() => txs.completeTransaction(tx.id)).toThrow();
    txs.transitionToConfirming(tx.id, 'chainhash', 1);
    expect(() => txs.completeTransaction(tx.id)).toThrow(/confirmations/);
    expect(() => txs.failTransaction(tx.id, 'after broadcast')).toThrow();
    const done = txs.transitionToConfirming(tx.id, 'chainhash', 2);
    expect(done.state).toBe('COMPLETED');
    expect(ledger.getAvailableUnits('alice', 'BTC')).toBe(250000000n);
    expect(ledger.getLockedUnits('alice', 'BTC')).toBe(0n);
  });

  it('blocks unfunded P2P holds', () => {
    const { p2pEscrow: p2p } = createWalletServices();
    for (const userId of ['a','b']) p2p.acceptRegionConsent({ userId, zone: 'EU', version: '1', ipAddress: '127.0.0.1' });
    expect(() => p2p.createP2pOrder({ sellerUserId: 'a', buyerUserId: 'b', asset: 'USDT', assetAmount: '1', fiatCurrency: 'EUR', fiatAmount: '1', zone: 'EU' })).toThrow(/Insufficient/);
  });

  it('denies unverifiable MFA and refuses cross-network reuse', () => {
    const now = Date.now();
    const req = { userId: 'a', asset: 'USDT', network: 'ERC20', amountUsd: 1, destinationAddress: '0xAbc', mfaCodeProvided: '123456' };
    const profile = { userId: 'a', tier: 'TIER_2' as const, dailyWithdrawnUsd: 0, mfaEnabled: true };
    const gate = new WithdrawalGateService();
    gate.setUserSecurityProfile(profile);
    gate.whitelistAddress('a', 'USDT', 'ERC20', req.destinationAddress, 'test', now - 90000000);
    expect(gate.evaluateWithdrawal(req, now).allowed).toBe(false);
    const trusted = new WithdrawalGateService(() => true);
    trusted.setUserSecurityProfile(profile);
    trusted.whitelistAddress('a', 'USDT', 'ERC20', req.destinationAddress, 'test', now - 90000000);
    expect(trusted.evaluateWithdrawal({ ...req, network: 'TRC20' }, now).allowed).toBe(false);
    expect(trusted.evaluateWithdrawal({ ...req, amountUsd: Number.NaN }, now).allowed).toBe(false);
    expect(trusted.evaluateWithdrawal({ ...req, amountUsd: 50000 }, now)).toMatchObject({ decision: 'MANUAL_REVIEW', allowed: false });
  });

  it('rejects proof field tampering and attacker-selected roots', () => {
    const por = new ProofOfReservesService();
    por.buildMerkleTree([{ userId: 'a', asset: 'BTC', amount: '1', salt: 'demo' }]);
    const proof = por.generateInclusionProof('a', 'BTC');
    expect(por.verifyInclusionProof({ ...proof, amount: '9' })).toBe(false);
    const other = new ProofOfReservesService();
    other.buildMerkleTree([{ userId: 'a', asset: 'BTC', amount: '9', salt: 'demo' }]);
    expect(por.verifyInclusionProof(other.generateInclusionProof('a', 'BTC'))).toBe(false);
  });

  it('rejects duplicate trusted approval keys, wrong role, and cross-session replay', () => {
    const keys = [0,1,2].map(() => generateKeyPairSync('ml-dsa-65'));
    const pem = (i: number) => keys[i].publicKey.export({ type: 'spki', format: 'pem' }) as string;
    expect(() => new PostQuantumAuthorization({ EXCHANGE_KMS: pem(0), CO_SIGNER_POLICY: pem(0), DISASTER_RECOVERY_CUSTODIAN: pem(2) })).toThrow(/distinct/);
    const vault = new MpcVaultService(new PostQuantumAuthorization({ EXCHANGE_KMS: pem(0), CO_SIGNER_POLICY: pem(1), DISASTER_RECOVERY_CUSTODIAN: pem(2) }));
    const intent = { userId: 'a', asset: 'ONXC' as const, amount: '1', destination: 'demo', userKycTier: 1 };
    const first = vault.initiateWithdrawalSession(intent);
    const second = vault.initiateWithdrawalSession(intent);
    const signature = sign(null, approvalPayload(first, 'EXCHANGE_KMS'), keys[0].privateKey);
    expect(() => vault.submitKeyShare(second.sessionId, 'EXCHANGE_KMS', signature)).toThrow(/Invalid/);
    expect(() => vault.submitKeyShare(first.sessionId, 'CO_SIGNER_POLICY', signature)).toThrow(/Invalid/);
  });

  it('exposes truthful security status and blocks all financial routes in default runtime', async () => {
    const server = createWalletServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      expect((await fetch(base + '/health')).status).toBe(200);
      expect((await fetch(base + '/api/health/ready')).status).toBe(503);
      const status = await (await fetch(base + '/api/v1/wallet/security/status')).json();
      expect(status).toMatchObject({ quantumSafe: false, productionReady: false });
      for (const path of ['/transaction/create', '/withdraw/evaluate', '/dashboard/bootstrap', '/por/latest']) {
        const response = await fetch(base + '/api/wallet' + path, { method: path.includes('bootstrap') || path.includes('latest') ? 'GET' : 'POST' });
        expect(response.status).toBe(503);
      }
    } finally { await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); }
  });
});
