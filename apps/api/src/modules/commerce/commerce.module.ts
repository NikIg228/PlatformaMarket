import { OrderProposalsController } from "./order-proposals.controller";
import { OrderProposalsService } from "./order-proposals.service";
import { OrderProposalTimersService } from "./order-proposal-timers.service";
import { OrderResponseService } from "./order-response.service";
import { SupplierCalendarController } from "./supplier-calendar.controller";
import { SupplierCalendarService } from "./supplier-calendar.service";
import { OrderDiscrepancyController } from "./order-discrepancy.controller";
import { OrderDiscrepancyService } from "./order-discrepancy.service";
import { SupplierAuxiliaryReadsService } from "./supplier-auxiliary-reads.service";
import { Module } from "@nestjs/common";
import { InventoryModule } from "../inventory/inventory.module";
import { SuppliersModule } from "../suppliers/suppliers.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { ComplianceModule } from "../compliance/compliance.module";
import { CommerceController } from "./commerce.controller";
import { CommerceService } from "./commerce.service";
import { MarketplaceAgreementsModule } from "../agreements/marketplace-agreements.module";
import { TransferCorrectionService } from "./transfer-correction.service";
import { OrderWorkflowController } from "./order-workflow.controller";
import { OrderWorkflowService } from "./order-workflow.service";
import { WorkspaceReadsController } from "./workspace-reads.controller";
import { WorkspaceReadsService } from "./workspace-reads.service";
import { SupplierPaymentPolicyController } from "./supplier-payment-policy.controller";
import { SupplierPaymentPolicyService } from "./supplier-payment-policy.service";
import { PaymentReviewService } from "./payment-review.service";
import { CommerceAnalyticsController } from "./commerce-analytics.controller";
import { CommerceAnalyticsService } from "./commerce-analytics.service";
import { DocumentsModule } from "../documents/documents.module";
import { LogisticsModule } from '../logistics/logistics.module';
import { CommissionPackagesController } from "./commission-packages.controller";
import { CommissionPackagesService } from "./commission-packages.service";
import { AuthSessionsModule } from "../identity/auth-sessions.module";
import { PersonalCartController } from "./personal-cart.controller";
import { PersonalCartService } from "./personal-cart.service";

@Module({
  imports: [InventoryModule, SuppliersModule, IntegrationsModule, ComplianceModule, MarketplaceAgreementsModule, DocumentsModule, LogisticsModule, AuthSessionsModule],
  controllers: [OrderProposalsController, SupplierCalendarController, OrderDiscrepancyController, CommerceController, OrderWorkflowController, WorkspaceReadsController, SupplierPaymentPolicyController, CommerceAnalyticsController, CommissionPackagesController, PersonalCartController],
  providers: [TransferCorrectionService, OrderProposalsService, OrderProposalTimersService, OrderResponseService, SupplierCalendarService, OrderDiscrepancyService, SupplierAuxiliaryReadsService, CommerceService, OrderWorkflowService, WorkspaceReadsService, SupplierPaymentPolicyService, PaymentReviewService, CommerceAnalyticsService, CommissionPackagesService, PersonalCartService],
  exports: [CommerceService, OrderWorkflowService],
})
export class CommerceModule {}
