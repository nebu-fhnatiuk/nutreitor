import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from "@nestjs/common";
import {
  agentChatSchema,
  foodPhotoRequestSchema,
  foodSearchSchema,
  planDraftRequestSchema,
  portalAgentChatSchema,
  type AgentChatDto,
  type AgentChatResponse,
  type AgentConsentDto,
  type AgentConversationDetailDto,
  type AgentConversationSummaryDto,
  type FoodDto,
  type FoodPhotoAnalysisDto,
  type FoodPhotoRequestDto,
  type FoodSearchQuery,
  type PlanDraftDto,
  type PlanDraftRequestDto,
  type PortalAgentChatDto,
} from "@nutreitor/shared";

import { CapabilityGuard } from "../../core/auth/capability.guard.js";
import { ModuleGuard } from "../../core/auth/module.guard.js";
import { JwtAuthGuard } from "../../core/auth/guards/jwt-auth.guard.js";
import { RequireCapability } from "../../core/auth/require-capability.decorator.js";
import { RequireModule } from "../../core/auth/require-module.decorator.js";
import { ZodValidationPipe } from "../../core/pipes/zod-validation.pipe.js";
import { FoodsService } from "../foods/foods.service.js";
import { AgentsService } from "./agents.service.js";

/**
 * Gateway de agentes — lado PROFESIONAL (`agent:use`). NUTRI sobre un paciente
 * asignado, y supervisión de las charlas del paciente con los asistentes del portal
 * (CHEF/PSICO). El scoping fino y la firma del contexto los hace el service.
 */
@Controller("agents")
@UseGuards(JwtAuthGuard, CapabilityGuard, ModuleGuard)
@RequireModule("agents")
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Post("chat")
  @RequireCapability("agent:use")
  chat(
    @Body(new ZodValidationPipe(agentChatSchema)) dto: AgentChatDto,
  ): Promise<AgentChatResponse> {
    return this.agents.chat(dto);
  }

  /** NUTRI arma un borrador de plan (día tipo) para revisar en el editor. */
  @Post("plan-draft")
  @RequireCapability("agent:use", "plan:write")
  planDraft(
    @Body(new ZodValidationPipe(planDraftRequestSchema)) dto: PlanDraftRequestDto,
  ): Promise<PlanDraftDto> {
    return this.agents.planDraft(dto);
  }

  /** Charlas del paciente con los asistentes del portal (para el profesional asignado). */
  @Get("conversations")
  @RequireCapability("agent:use")
  listConversations(
    @Query("patientId", new ParseUUIDPipe()) patientId: string,
  ): Promise<AgentConversationSummaryDto[]> {
    return this.agents.listPatientConversations(patientId);
  }

  @Get("conversations/:id")
  @RequireCapability("agent:use")
  getConversation(
    @Param("id", new ParseUUIDPipe()) id: string,
  ): Promise<AgentConversationDetailDto> {
    return this.agents.getConversation(id);
  }
}

/**
 * Gateway de agentes — lado PACIENTE (`portal:agent`). CHEF y PSICO sobre la PROPIA
 * ficha (el service resuelve "mi paciente"; nunca recibe un patientId del cliente).
 * Requiere consentimiento; PSICO además requiere profesional asignado (supervisado).
 */
@Controller("portal/agents")
@UseGuards(JwtAuthGuard, CapabilityGuard, ModuleGuard)
@RequireModule("agents")
export class PortalAgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get("consent")
  @RequireCapability("portal:agent")
  getConsent(): Promise<AgentConsentDto> {
    return this.agents.getConsent();
  }

  @Post("consent")
  @RequireCapability("portal:agent")
  acceptConsent(): Promise<AgentConsentDto> {
    return this.agents.acceptConsent();
  }

  @Post("chat")
  @RequireCapability("portal:agent")
  chat(
    @Body(new ZodValidationPipe(portalAgentChatSchema)) dto: PortalAgentChatDto,
  ): Promise<AgentChatResponse> {
    return this.agents.chatAsPatient(dto);
  }
}

/**
 * Foto de comida del deportista (KAN-110). Misma capability que los asistentes: el
 * paciente no tiene `food:read`, así que el buscador de alimentos para corregir lo
 * que reconoció la IA cuelga de acá.
 */
@Controller("portal/me")
@UseGuards(JwtAuthGuard, CapabilityGuard, ModuleGuard)
@RequireModule("agents")
export class PortalFoodPhotoController {
  constructor(
    private readonly agents: AgentsService,
    private readonly foods: FoodsService,
  ) {}

  @Post("food-photo")
  @RequireCapability("portal:agent")
  analyze(
    @Body(new ZodValidationPipe(foodPhotoRequestSchema)) dto: FoodPhotoRequestDto,
  ): Promise<FoodPhotoAnalysisDto> {
    return this.agents.analyzeFoodPhoto(dto);
  }

  @Get("foods")
  @RequireCapability("portal:agent")
  searchFoods(
    @Query(new ZodValidationPipe(foodSearchSchema)) query: FoodSearchQuery,
  ): Promise<FoodDto[]> {
    return this.foods.search(query);
  }
}
