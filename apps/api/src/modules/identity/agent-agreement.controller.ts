import { BadRequestException, Body, Controller, Get, Header, Param, ParseIntPipe, ParseUUIDPipe, Post, Req, StreamableFile, UnauthorizedException } from "@nestjs/common";
import { prepareAgentAgreementSchema, signAgentAgreementSchema } from "@marketplace/schemas";
import { ApiCookieAuth, ApiOkResponse, ApiProduces, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { ApiCoreBody, ApiCoreErrors, ApiCoreResponse } from "../../platform/openapi/core-openapi";
import { AgentAgreementService } from "./agent-agreement.service";
import { AuthSessionsService } from "./auth-sessions.service";
import { cookies, equal } from "./session-cookie-values";

@Controller("auth/agent-program/agreement") @ApiTags("agent-program") @ApiCookieAuth("mp_refresh") @ApiCoreErrors()
export class AgentAgreementController {
  constructor(private readonly sessions: AuthSessionsService, private readonly agreements: AgentAgreementService) {}

  private async actor(request: Request, expectedAccount?: string) {
    const jar = cookies(request.header("cookie"));
    if (expectedAccount) {
      const csrf = request.header("x-csrf-token");
      if (!csrf || !jar.mp_csrf || !equal(csrf, jar.mp_csrf)) throw new UnauthorizedException("CSRF validation failed");
    }
    const { account, sessionId } = await this.sessions.agentSession(jar.mp_refresh);
    if (expectedAccount && expectedAccount !== account.id) throw new UnauthorizedException("Аккаунт изменился. Обновите страницу.");
    return { userId: account.id, sessionId };
  }

  @Get() @Header("Cache-Control", "private, no-store") @ApiCoreResponse("AgentAgreementView")
  async current(@Req() request: Request) { return this.agreements.read(await this.actor(request)); }

  @Get("editions/:version/pdf") @Header("Cache-Control", "private, no-store") @ApiProduces("application/pdf") @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  async edition(@Req() request: Request, @Param("version", ParseIntPipe) version: number) {
    return this.pdf(await this.agreements.editionPdf(await this.actor(request), version));
  }

  @Get("originals/:id/pdf") @Header("Cache-Control", "private, no-store") @ApiProduces("application/pdf") @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  async original(@Req() request: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.pdf(await this.agreements.originalPdf(await this.actor(request), id));
  }

  private pdf(bytes: Uint8Array) {
    return new StreamableFile(Buffer.from(bytes), { type: "application/pdf", disposition: 'inline; filename="agent-agreement.pdf"' });
  }

  @Post("prepare") @Header("Cache-Control", "private, no-store") @ApiCoreBody("PrepareAgentAgreementRequest") @ApiCoreResponse("AgentAgreementView", 201)
  @Throttle({ ip: { limit: 12, ttl: 60_000 } })
  async prepare(@Req() request: Request, @Body() body: unknown) {
    const parsed = prepareAgentAgreementSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Проверьте редакцию договора");
    return this.agreements.prepare(await this.actor(request, parsed.data.expectedAccountId), parsed.data.version);
  }

  @Post("sign") @Header("Cache-Control", "private, no-store") @ApiCoreBody("SignAgentAgreementRequest") @ApiCoreResponse("AgentAgreementView", 201)
  @Throttle({ ip: { limit: 12, ttl: 60_000 } })
  async sign(@Req() request: Request, @Body() body: unknown) {
    const parsed = signAgentAgreementSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Проверьте данные подписи");
    return this.agreements.sign(await this.actor(request, parsed.data.expectedAccountId), parsed.data);
  }
}
