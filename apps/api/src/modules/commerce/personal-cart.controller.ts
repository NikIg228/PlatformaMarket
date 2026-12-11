import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, Res, UnauthorizedException } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import type { z } from "zod";
import { personalCartAddSchema, personalCartCreateSchema, personalCartRepriceSchema, personalCartUpdateSchema, personalCartVersionSchema } from "@marketplace/schemas";
import { ApiCoreBody, ApiCoreErrors, ApiCoreResponse, ApiUuidParam } from "../../platform/openapi/core-openapi";
import { AuthSessionsService } from "../identity/auth-sessions.service";
import { cookies, equal } from "../identity/session-cookie-values";
import { PersonalCartService } from "./personal-cart.service";

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new BadRequestException(result.error.flatten());
  return result.data;
}

@ApiTags("personal-cart")
@ApiCookieAuth("mp_refresh")
@ApiCoreErrors()
@Controller("auth/personal-cart")
export class PersonalCartController {
  constructor(private readonly carts: PersonalCartService, private readonly sessions: AuthSessionsService) {}

  private account(request: Request) {
    return this.sessions.personalCartAccount(cookies(request.header("cookie")).mp_refresh);
  }

  private async writeActor(request: Request, expectedAccountId: string) {
    const jar = cookies(request.header("cookie"));
    const csrf = request.header("x-csrf-token");
    if (!csrf || !jar.mp_csrf || !equal(csrf, jar.mp_csrf)) throw new UnauthorizedException("Подтвердите личную сессию и повторите действие");
    const account = await this.sessions.personalCartAccount(jar.mp_refresh);
    if (account.id !== expectedAccountId) throw new UnauthorizedException("Аккаунт изменился. Обновите страницу.");
    return account.id;
  }

  @Get("account") @Header("Cache-Control", "private, no-store") @ApiCoreResponse("PersonalCartAccount")
  currentAccount(@Req() request: Request) { return this.account(request); }

  @Get("current") @Header("Cache-Control", "private, no-store") @ApiCoreResponse("PersonalCartCurrent")
  async current(@Req() request: Request, @Res() response: Response) {
    return response.json(await this.carts.current((await this.account(request)).id));
  }

  @Post() @ApiCoreBody("PersonalCartCreateRequest") @ApiCoreResponse("PersonalCart", 201)
  async create(@Req() request: Request, @Body() body: unknown) {
    const input = parse(personalCartCreateSchema, body);
    return this.carts.create(await this.writeActor(request, input.expectedAccountId));
  }

  @Get(":cartId") @Header("Cache-Control", "private, no-store") @ApiUuidParam("cartId", "Personal cart identifier") @ApiCoreResponse("PersonalCart")
  async get(@Req() request: Request, @Param("cartId", ParseUUIDPipe) cartId: string) {
    return this.carts.get(cartId, (await this.account(request)).id);
  }

  @Post(":cartId/items") @ApiUuidParam("cartId", "Personal cart identifier") @ApiCoreBody("PersonalCartAddRequest") @ApiCoreResponse("PersonalCart", 201)
  async add(@Req() request: Request, @Param("cartId", ParseUUIDPipe) cartId: string, @Body() body: unknown) {
    const input = parse(personalCartAddSchema, body);
    return this.carts.add(cartId, input, await this.writeActor(request, input.expectedAccountId));
  }

  @Patch(":cartId/items/:itemId") @ApiUuidParam("cartId", "Personal cart identifier") @ApiUuidParam("itemId", "Personal item identifier") @ApiCoreBody("PersonalCartUpdateRequest") @ApiCoreResponse("PersonalCart")
  async update(@Req() request: Request, @Param("cartId", ParseUUIDPipe) cartId: string, @Param("itemId", ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    const input = parse(personalCartUpdateSchema, body);
    return this.carts.update(cartId, itemId, input, await this.writeActor(request, input.expectedAccountId));
  }

  @Delete(":cartId/items/:itemId") @ApiUuidParam("cartId", "Personal cart identifier") @ApiUuidParam("itemId", "Personal item identifier") @ApiCoreBody("PersonalCartVersionRequest") @ApiCoreResponse("PersonalCart")
  async remove(@Req() request: Request, @Param("cartId", ParseUUIDPipe) cartId: string, @Param("itemId", ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    const input = parse(personalCartVersionSchema, body);
    return this.carts.remove(cartId, itemId, input, await this.writeActor(request, input.expectedAccountId));
  }

  @Post(":cartId/validate") @HttpCode(200) @Header("Cache-Control", "private, no-store") @ApiUuidParam("cartId", "Personal cart identifier") @ApiCoreResponse("PersonalCartValidation")
  async validate(@Req() request: Request, @Param("cartId", ParseUUIDPipe) cartId: string) {
    return this.carts.validate(cartId, (await this.account(request)).id);
  }

  @Post(":cartId/reprice") @ApiUuidParam("cartId", "Personal cart identifier") @ApiCoreBody("PersonalCartRepriceRequest") @ApiCoreResponse("PersonalCart", 201)
  async accept(@Req() request: Request, @Param("cartId", ParseUUIDPipe) cartId: string, @Body() body: unknown) {
    const input = parse(personalCartRepriceSchema, body);
    return this.carts.reprice(cartId, input, await this.writeActor(request, input.expectedAccountId));
  }
}
