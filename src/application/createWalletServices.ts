import { WalletService } from '../service/WalletService.js';
import { MpcVaultService } from '../service/MpcVaultService.js';
import { BlockchainDepositListener } from '../service/BlockchainDepositListener.js';
import { ProofOfReservesService } from '../service/ProofOfReservesService.js';
import { DoubleEntryLedgerService } from '../service/DoubleEntryLedgerService.js';
import { ReconciliationEngine } from '../service/ReconciliationEngine.js';
import { TravelRuleService } from '../service/TravelRuleService.js';
import { TransactionFraudGuard } from '../service/TransactionFraudGuard.js';
import { EventOutboxRelayerService } from '../service/EventOutboxRelayerService.js';
import { TransactionStateMachine } from '../service/TransactionStateMachine.js';
import { DashboardBootstrapService } from '../service/DashboardBootstrapService.js';
import { P2pEscrowService } from '../service/P2pEscrowService.js';
import { WithdrawalGateService } from '../service/WithdrawalGateService.js';
import { DigitalAssetRegistry } from '../registry/DigitalAssetRegistry.js';

export function createWalletServices() {
  const ledger = new DoubleEntryLedgerService();
  const custody = new MpcVaultService();
  return {
    ledger, custody,
    wallet: new WalletService(ledger),
    depositListener: new BlockchainDepositListener(),
    porService: new ProofOfReservesService(),
    reconciliation: new ReconciliationEngine(ledger, custody),
    travelRule: new TravelRuleService(),
    fraudGuard: new TransactionFraudGuard(),
    outboxRelayer: new EventOutboxRelayerService(),
    txStateMachine: new TransactionStateMachine(ledger),
    dashboardBootstrap: new DashboardBootstrapService(),
    p2pEscrow: new P2pEscrowService(ledger),
    withdrawalGate: new WithdrawalGateService(),
    digitalAssets: DigitalAssetRegistry.getInstance(),
  };
}

export type WalletServices = ReturnType<typeof createWalletServices>;
