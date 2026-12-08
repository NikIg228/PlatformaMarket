import { ConflictException, Injectable, UnauthorizedException } from "@nestjs/common";
import { agentAccountProgramSchema, type AgentAccountProgram } from "@marketplace/schemas";
import { randomBytes } from "node:crypto";
import { PrismaService } from "../../platform/prisma/prisma.service";
import { describeAgentWindow } from "../onboarding/agent-receipt-window";

type Account = AgentAccountProgram["account"];

@Injectable()
export class AgentProgramService {
  constructor(private readonly prisma: PrismaService) {}

  async read(account: Account): Promise<AgentAccountProgram> {
    const profile = await this.prisma.supplierAgentProfile.findUnique({ where: { userId: account.id }, select: {
      code: true, status: true, suppliers: {
        orderBy: [{ attributedAt: "desc" }, { supplierOrganizationId: "asc" }],
        select: { supplierOrganizationId: true, attributedAt: true, firstReceivedAt: true, supplier: { select: { displayName: true } } },
      },
    } });
    if (!profile) return { account, program: { status: "NOT_ENROLLED" } };
    if (profile.status !== "ACTIVE") return { account, program: { status: "INACTIVE" } };
    const now = new Date();
    return agentAccountProgramSchema.parse({ account, program: { status: "ACTIVE", code: profile.code, suppliers: profile.suppliers.map(row => ({
      id: row.supplierOrganizationId, name: row.supplier.displayName, attributedAt: row.attributedAt.toISOString(),
      ...describeAgentWindow(row.firstReceivedAt, now),
    })) } });
  }

  async activate(account: Account) {
    await this.prisma.$transaction(async tx => {
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "User" WHERE id = ${account.id}::uuid AND status = 'ACTIVE' AND "emailVerifiedAt" IS NOT NULL FOR SHARE
      `;
      if (!user) throw new UnauthorizedException("Войдите в личный аккаунт");
      const inserted = await tx.supplierAgentProfile.createMany({ skipDuplicates: true, data: {
        userId: account.id, code: randomBytes(8).toString("hex").toUpperCase(),
      } });
      if (inserted.count) await tx.auditLog.create({ data: {
        actorId: account.id, action: "agent.profile.activated", entityType: "SupplierAgentProfile", entityId: account.id,
      } });
      else if (!await tx.supplierAgentProfile.findUnique({ where: { userId: account.id }, select: { userId: true } }))
        throw new ConflictException("Повторите подключение к программе");
    });
    return this.read(account);
  }
}
