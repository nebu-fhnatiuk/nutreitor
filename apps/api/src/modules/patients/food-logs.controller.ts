import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from "@nestjs/common";
import { adherenceRangeSchema, type AdherenceRangeDto, type FoodLogDayDto } from "@nutreitor/shared";

import { LogsAccess } from "../../core/audit/access-log.decorator.js";
import { CapabilityGuard } from "../../core/auth/capability.guard.js";
import { JwtAuthGuard } from "../../core/auth/guards/jwt-auth.guard.js";
import { RequireCapability } from "../../core/auth/require-capability.decorator.js";
import { ZodValidationPipe } from "../../core/pipes/zod-validation.pipe.js";
import { FoodLogsService } from "./food-logs.service.js";

/** Lo que el deportista registró con la foto de comida, visto por el profesional (KAN-110). */
@Controller("patients/:patientId/food-logs")
@UseGuards(JwtAuthGuard, CapabilityGuard)
export class FoodLogsController {
  constructor(private readonly foodLogs: FoodLogsService) {}

  @Get()
  @LogsAccess("food_logs", { patientParam: "patientId" })
  @RequireCapability("plan:read")
  list(
    @Param("patientId", ParseUUIDPipe) patientId: string,
    @Query(new ZodValidationPipe(adherenceRangeSchema)) range: AdherenceRangeDto,
  ): Promise<FoodLogDayDto[]> {
    return this.foodLogs.listForPatient(patientId, range);
  }
}
