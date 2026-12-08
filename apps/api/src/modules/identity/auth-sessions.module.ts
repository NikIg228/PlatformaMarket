import { Module } from "@nestjs/common";
import { AuthSessionsController } from "./auth-sessions.controller";
import { AuthSessionsService } from "./auth-sessions.service";
import { OidcVerifierService } from "./oidc-verifier.service";
import { OnboardingModule } from "../onboarding/onboarding.module";
import { RegistrationResumeController } from "./registration-resume.controller";
import { RegistrationResumeService } from "./registration-resume.service";
import { PersonalProfileController } from "./personal-profile.controller";
import { PersonalProfileService } from "./personal-profile.service";
import { AgentProgramController } from "./agent-program.controller";
import { AgentProgramService } from "./agent-program.service";
import { AgentReconciliationService } from "./agent-reconciliation.service";
import { AgentReconciliationTestSigningService } from "./agent-reconciliation-test-signing.service";
import { AgentAgreementController } from "./agent-agreement.controller";
import { AgentAgreementService } from "./agent-agreement.service";
import { IdentitySigningModule } from "../identity-signing/identity-signing.module";

@Module({ imports: [OnboardingModule, IdentitySigningModule], controllers: [AuthSessionsController, RegistrationResumeController, PersonalProfileController, AgentProgramController, AgentAgreementController], providers: [AuthSessionsService, OidcVerifierService, RegistrationResumeService, PersonalProfileService, AgentProgramService, AgentAgreementService, AgentReconciliationService, AgentReconciliationTestSigningService], exports: [AuthSessionsService] })
export class AuthSessionsModule {}
