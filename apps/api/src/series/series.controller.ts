import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { RequiresWorkspace } from '../common/decorators/auth.decorator';
import { WorkspaceId } from '../common/decorators/user.decorator';
import { SeriesService } from './series.service';
import { SERIES_MAX_DELAY_MINUTES, SERIES_MAX_TEXT, SERIES_MIN_DELAY_MINUTES } from './series-content';

class SeriesStepDto {
  @IsInt() @Min(SERIES_MIN_DELAY_MINUTES) @Max(SERIES_MAX_DELAY_MINUTES)
  delayMinutes!: number;

  @IsString() @MinLength(1) @MaxLength(SERIES_MAX_TEXT + 200)
  content!: string;
}

/** S4-05/S4-06: серія повідомлень після подарунка. */
@Controller('api/lead-magnets/:giftId/series')
@RequiresWorkspace()
export class SeriesController {
  constructor(private series: SeriesService) {}

  @Get()
  get(@WorkspaceId() workspaceId: string, @Param('giftId') giftId: string) {
    return this.series.get(workspaceId, giftId);
  }

  @Post('steps')
  add(@WorkspaceId() workspaceId: string, @Param('giftId') giftId: string, @Body() dto: SeriesStepDto) {
    return this.series.addStep(workspaceId, giftId, dto);
  }

  @Patch('steps/:stepId')
  update(
    @WorkspaceId() workspaceId: string,
    @Param('giftId') giftId: string,
    @Param('stepId') stepId: string,
    @Body() dto: SeriesStepDto,
  ) {
    return this.series.updateStep(workspaceId, giftId, stepId, dto);
  }

  @Delete('steps/:stepId')
  remove(@WorkspaceId() workspaceId: string, @Param('giftId') giftId: string, @Param('stepId') stepId: string) {
    return this.series.removeStep(workspaceId, giftId, stepId);
  }
}
