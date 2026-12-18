import { describe, expect, it, vi } from 'vitest';
import { BotReportScheduler } from './bot-report.scheduler';

describe('BotReportScheduler', () => {
  it('прибирає стару задачу 07:00 за назвою, навіть без id, і лишає щогодинну', async () => {
    const queue = {
      getRepeatableJobs: vi.fn().mockResolvedValue([
        { key: 'old-key', name: 'daily-report', id: null, pattern: '0 7 * * *' },
        { key: 'hourly-key', name: 'digest-dispatch', id: 'bot-digest-hourly', pattern: '5 * * * *' },
      ]),
      removeRepeatableByKey: vi.fn().mockResolvedValue(true),
      add: vi.fn().mockResolvedValue(undefined),
    };
    const scheduler = new BotReportScheduler(queue as never);

    await scheduler.onModuleInit();

    expect(queue.removeRepeatableByKey).toHaveBeenCalledTimes(1);
    expect(queue.removeRepeatableByKey).toHaveBeenCalledWith('old-key');
    expect(queue.add).toHaveBeenCalledWith('digest-dispatch', { trigger: 'scheduled' }, expect.objectContaining({ jobId: 'bot-digest-hourly' }));
  });
});
