import { BadRequestException, Body, Controller, Get, Header, Param, Post, Query, Req, StreamableFile, UnauthorizedException } from "@nestjs/common";
import { activateAgentProgramSchema, agentReconciliationMonthSchema, agentReconciliationRowIdSchema, openAgentReconciliationDisputeSchema, saveAgentReconciliationSchema, verifyAgentReconciliationSignatureSchema } from "@marketplace/schemas";
import { ApiCookieAuth, ApiOkResponse, ApiParam, ApiProduces, ApiQuery, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { ApiCoreBody, ApiCoreErrors, ApiCoreResponse } from "../../platform/openapi/core-openapi";
import { AgentProgramService } from "./agent-program.service";
import { AgentReconciliationService } from "./agent-reconciliation.service";
import { AgentReconciliationTestSigningService } from "./agent-reconciliation-test-signing.service";
import { AuthSessionsService } from "./auth-sessions.service";
import { cookies, equal } from "./session-cookie-values";

@ApiTags("agent-program")
@ApiCookieAuth("mp_refresh")
@ApiCoreErrors()
@Controller("auth/agent-program")
export class AgentProgramController {
  constructor(private readonly sessions: AuthSessionsService, private readonly programs: AgentProgramService,
    private readonly reconciliation: AgentReconciliationService, private readonly testSigning: AgentReconciliationTestSigningService) {}

  @Get() @Header("Cache-Control", "no-store") @ApiCoreResponse("AgentAccountProgram")
  async read(@Req() request: Request) {
    return this.programs.read(await this.sessions.agentAccount(cookies(request.header("cookie")).mp_refresh));
  }

  @Get("reconciliation/:month") @Header("Cache-Control", "private, no-store")
  @ApiParam({ name: "month", example: "2026-11" }) @ApiCoreResponse("AgentReconciliation")
  @ApiQuery({ name: "expectedAccountId", required: true, type: String })
  async readReconciliation(@Req() request: Request, @Param("month") month: string, @Query("expectedAccountId") expectedAccountId: string) {
    const account = await this.reconciliationReadAccount(request, expectedAccountId);
    return this.reconciliation.month(account.id, this.reconciliationMonth(month));
  }

  @Get("reconciliation/:month/test-signing/pdf") @Header("Cache-Control", "private, no-store")
  @ApiParam({ name: "month", example: "2026-10" }) @ApiQuery({ name: "expectedAccountId", required: true, type: String })
  @ApiProduces("application/pdf") @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  async testSigningPdf(@Req() request: Request, @Param("month") month: string, @Query("expectedAccountId") expectedAccountId: string) {
    const account = await this.reconciliationReadAccount(request, expectedAccountId);
    const bytes = await this.reconciliation.testSigningPdf(account.id, this.reconciliationMonth(month));
    return new StreamableFile(bytes, { type: "application/pdf", disposition: 'inline; filename="reconciliation-test.pdf"' });
  }

  @Post("reconciliation/:month/test-signing/prepare") @Header("Cache-Control", "private, no-store")
  @ApiParam({ name: "month", example: "2026-11" })
  @ApiCoreBody("SaveAgentReconciliation") @ApiCoreResponse("AgentReconciliationSigningPreparation", 201)
  @Throttle({ ip: { limit: 12, ttl: 60_000 } })
  async prepareTestSignature(@Req() request: Request, @Param("month") month: string, @Body() body: unknown) {
    const input = saveAgentReconciliationSchema.safeParse(body);
    if (!input.success) throw new BadRequestException("Проверьте данные сверки");
    const actor = await this.testSigningActor(request, input.data.expectedAccountId);
    return this.testSigning.prepare(actor, this.reconciliationMonth(month));
  }

  @Post("reconciliation/:month/test-signing/verify") @Header("Cache-Control", "private, no-store")
  @ApiParam({ name: "month", example: "2026-11" })
  @ApiCoreBody("VerifyAgentReconciliationSignature") @ApiCoreResponse("AgentReconciliationTestReceipt", 201)
  @ApiCoreResponse("ErrorResponse", 422) @ApiCoreResponse("ErrorResponse", 503)
  @Throttle({ ip: { limit: 12, ttl: 60_000 } })
  async verifyTestSignature(@Req() request: Request, @Param("month") month: string, @Body() body: unknown) {
    const input = verifyAgentReconciliationSignatureSchema.safeParse(body);
    if (!input.success) throw new BadRequestException("Проверьте данные подписи");
    const actor = await this.testSigningActor(request, input.data.expectedAccountId);
    return this.testSigning.verify(actor, this.reconciliationMonth(month), input.data);
  }

  @Post("reconciliation/:month") @Header("Cache-Control", "private, no-store")
  @ApiParam({ name: "month", example: "2026-11" })
  @ApiCoreBody("SaveAgentReconciliation") @ApiCoreResponse("AgentReconciliation", 201)
  @Throttle({ ip: { limit: 24, ttl: 60_000 }, user: { limit: 12, ttl: 60_000 } })
  async saveReconciliation(@Req() request: Request, @Param("month") month: string, @Body() body: unknown) {
    const account = await this.reconciliationWriteAccount(request);
    const input = saveAgentReconciliationSchema.safeParse(body);
    if (!input.success) throw new BadRequestException(input.error.flatten());
    if (input.data.expectedAccountId !== account.id) throw new UnauthorizedException("Аккаунт изменился. Обновите страницу.");
    return this.reconciliation.month(account.id, this.reconciliationMonth(month), true);
  }

  @Post("reconciliation/:month/rows/:rowId/disputes") @Header("Cache-Control", "private, no-store")
  @ApiParam({ name: "month", example: "2026-10" }) @ApiParam({ name: "rowId", type: String })
  @ApiCoreBody("OpenAgentReconciliationDispute") @ApiCoreResponse("AgentReconciliation", 201)
  @Throttle({ ip: { limit: 24, ttl: 60_000 }, user: { limit: 12, ttl: 60_000 } })
  async openDispute(@Req() request: Request, @Param("month") month: string, @Param("rowId") rowId: string, @Body() body: unknown) {
    const account = await this.reconciliationWriteAccount(request);
    const input = openAgentReconciliationDisputeSchema.safeParse(body);
    if (!input.success) throw new BadRequestException(input.error.flatten());
    if (input.data.expectedAccountId !== account.id) throw new UnauthorizedException("Аккаунт изменился. Обновите страницу.");
    if (!agentReconciliationRowIdSchema.safeParse(rowId).success) throw new BadRequestException("Укажите строку сверки");
    return this.reconciliation.openDispute(account.id, this.reconciliationMonth(month), rowId, input.data.reason);
  }

  private reconciliationWriteAccount(request: Request) {
    return this.reconciliationWriteSession(request).then(session => session.account);
  }

  private async testSigningActor(request: Request, expectedAccountId: string) {
    const { account, sessionId } = await this.reconciliationWriteSession(request);
    if (expectedAccountId !== account.id) throw new UnauthorizedException("Аккаунт изменился. Обновите страницу.");
    return { userId: account.id, sessionId };
  }

  private reconciliationWriteSession(request: Request) {
    const jar = cookies(request.header("cookie"));
    const token = request.header("x-csrf-token");
    if (!token || !jar.mp_csrf || !equal(token, jar.mp_csrf)) throw new UnauthorizedException("CSRF validation failed");
    return this.sessions.agentSession(jar.mp_refresh);
  }

  private async reconciliationReadAccount(request: Request, expectedAccountId: string) {
    const account = await this.sessions.agentAccount(cookies(request.header("cookie")).mp_refresh);
    if (expectedAccountId !== account.id) throw new UnauthorizedException("Аккаунт изменился. Обновите страницу.");
    return account;
  }

  private reconciliationMonth(month: string) {
    if (!agentReconciliationMonthSchema.safeParse(month).success) throw new BadRequestException("Укажите расчётный месяц");
    return month;
  }

  @Post() @Header("Cache-Control", "no-store") @ApiCoreBody("ActivateAgentProgram") @ApiCoreResponse("AgentAccountProgram", 201)
  @Throttle({ ip: { limit: 12, ttl: 60_000 }, user: { limit: 5, ttl: 60_000 } })
  async activate(@Req() request: Request, @Body() body: unknown) {
    const jar = cookies(request.header("cookie"));
    const token = request.header("x-csrf-token");
    if (!token || !jar.mp_csrf || !equal(token, jar.mp_csrf)) throw new UnauthorizedException("CSRF validation failed");
    const input = activateAgentProgramSchema.safeParse(body);
    if (!input.success) throw new BadRequestException(input.error.flatten());
    const account = await this.sessions.agentAccount(jar.mp_refresh);
    if (input.data.expectedAccountId !== account.id) throw new UnauthorizedException("Аккаунт изменился. Обновите страницу.");
    return this.programs.activate(account);
  }
}
