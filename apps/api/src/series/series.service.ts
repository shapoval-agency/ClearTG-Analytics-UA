import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SERIES_MAX_STEPS, SERIES_STOP_LABELS, validateSeriesStep } from './series-content';

export interface SeriesStepInput {
  delayMinutes: number;
  content: string;
}

/** S4-05/S4-06: кроки серії подарунка і її статистика в кабінеті. */
@Injectable()
export class SeriesService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  private async gift(workspaceId: string, giftId: string) {
    const gift = await this.prisma.leadMagnet.findFirst({
      where: { id: giftId, workspaceId },
      select: { id: true, botConnectionId: true },
    });
    if (!gift) throw new NotFoundException('Подарунок не знайдено');
    return gift;
  }

  /** Зміна кроків — тим, хто посередині серії, планувальник перерахує час. */
  private recheck(giftId: string) {
    return this.prisma.giftSeriesEnrollment.updateMany({
      where: { leadMagnetId: giftId, status: 'ACTIVE' },
      data: { nextCheckAt: new Date() },
    });
  }

  async get(workspaceId: string, giftId: string) {
    const gift = await this.gift(workspaceId, giftId);
    const [steps, byStatus, stopped, delivered] = await Promise.all([
      this.prisma.giftSeriesStep.findMany({
        where: { leadMagnetId: gift.id },
        orderBy: [{ delayMinutes: 'asc' }, { createdAt: 'asc' }],
      }),
      this.prisma.giftSeriesEnrollment.groupBy({ by: ['status'], where: { leadMagnetId: gift.id }, _count: true }),
      this.prisma.giftSeriesEnrollment.groupBy({
        by: ['stopReason'],
        where: { leadMagnetId: gift.id, status: 'STOPPED' },
        _count: true,
      }),
      this.prisma.giftSeriesDelivery.groupBy({
        by: ['stepId', 'status'],
        where: { step: { leadMagnetId: gift.id } },
        _count: true,
      }),
    ]);
    const count = (status: string) => byStatus.find((r) => r.status === status)?._count ?? 0;
    return {
      viaClientBot: Boolean(gift.botConnectionId),
      steps: steps.map((s) => ({
        id: s.id,
        delayMinutes: s.delayMinutes,
        content: s.content,
        sent: delivered.filter((d) => d.stepId === s.id && d.status === 'SENT').reduce((n, d) => n + d._count, 0),
        failed: delivered.filter((d) => d.stepId === s.id && d.status !== 'SENT').reduce((n, d) => n + d._count, 0),
      })),
      people: {
        active: count('ACTIVE'),
        done: count('DONE'),
        stopped: count('STOPPED'),
        stoppedBy: stopped.map((r) => ({
          reason: SERIES_STOP_LABELS[r.stopReason ?? ''] ?? 'інше',
          count: r._count,
        })),
      },
    };
  }

  async addStep(workspaceId: string, giftId: string, input: SeriesStepInput) {
    const gift = await this.gift(workspaceId, giftId);
    const error = validateSeriesStep(input);
    if (error) throw new BadRequestException(error);
    const total = await this.prisma.giftSeriesStep.count({ where: { leadMagnetId: gift.id } });
    if (total >= SERIES_MAX_STEPS) throw new BadRequestException(`У серії може бути до ${SERIES_MAX_STEPS} повідомлень`);
    const step = await this.prisma.giftSeriesStep.create({
      data: { leadMagnetId: gift.id, delayMinutes: input.delayMinutes, content: input.content.trim() },
    });
    await this.recheck(gift.id);
    await this.audit.log({ workspaceId, action: 'gift_series_step_added', entityType: 'lead_magnet', entityId: gift.id, metadata: { stepId: step.id } });
    return step;
  }

  async updateStep(workspaceId: string, giftId: string, stepId: string, input: SeriesStepInput) {
    const gift = await this.gift(workspaceId, giftId);
    const error = validateSeriesStep(input);
    if (error) throw new BadRequestException(error);
    const existing = await this.prisma.giftSeriesStep.findFirst({ where: { id: stepId, leadMagnetId: gift.id } });
    if (!existing) throw new NotFoundException('Повідомлення серії не знайдено');
    const step = await this.prisma.giftSeriesStep.update({
      where: { id: stepId },
      data: { delayMinutes: input.delayMinutes, content: input.content.trim() },
    });
    await this.recheck(gift.id);
    await this.audit.log({ workspaceId, action: 'gift_series_step_updated', entityType: 'lead_magnet', entityId: gift.id, metadata: { stepId } });
    return step;
  }

  /** Видалений крок нікому вже не прийде; надіслане раніше лишається у статистиці подарунка до видалення. */
  async removeStep(workspaceId: string, giftId: string, stepId: string) {
    const gift = await this.gift(workspaceId, giftId);
    const { count } = await this.prisma.giftSeriesStep.deleteMany({ where: { id: stepId, leadMagnetId: gift.id } });
    if (count === 0) throw new NotFoundException('Повідомлення серії не знайдено');
    await this.recheck(gift.id);
    await this.audit.log({ workspaceId, action: 'gift_series_step_removed', entityType: 'lead_magnet', entityId: gift.id, metadata: { stepId } });
    return { ok: true };
  }
}
