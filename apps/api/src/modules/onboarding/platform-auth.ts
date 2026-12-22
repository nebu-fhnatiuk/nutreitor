import {
  type CanActivate,
  ConflictException,
  type ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService, type JwtSignOptions } from "@nestjs/jwt";
import { users } from "@nutreitor/db";
import type { PlatformLoginResult, PlatformMe, PlatformMfaEnrollment } from "@nutreitor/shared";
import { timingEqualizerHash, verifyPassword } from "@nutreitor/db/password";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { CookieOptions, Request, Response } from "express";
import QRCode from "qrcode";

import { APP_ENV, type ApiEnv } from "../../core/config/app-config.module.js";
import { upgradePasswordHash } from "../../core/auth/auth.service.js";
import { AdminDbService } from "../../core/database/admin-db.service.js";
import { PLATFORM_MFA_BY_USER } from "../../core/rate-limit/rate-limit.rules.js";
import { RateLimitService } from "../../core/rate-limit/rate-limit.service.js";
import { openSecret, sealSecret } from "./mfa/secret-box.js";
import { generateSecret, matchStep, otpauthUri } from "./mfa/totp.js";

/**
 * Sesión de la consola de plataforma (ADR 0025). Separada de la de las orgs:
 *  - cookie propia (`platform_token`), host-only del dominio raíz: nunca viaja a
 *    un subdominio de tenant, ni la de un tenant llega acá;
 *  - JWT con `aud` propio: un token de tenant no sirve en la consola ni al revés;
 *  - corta y sin refresh: se re-ingresa;
 *  - el guard re-chequea `is_platform_admin` en cada request (revocar = bajar el flag)
 *    y rechaza requests con subdominio (la consola sólo vive en el dominio raíz).
 *
 * Segundo factor (KAN-14, ADR 0059): la contraseña sólo da un **pase** de 5 minutos
 * (cookie `platform_mfa`, otro `aud`) que sirve para dar de alta el TOTP o para
 * verificar el código. Recién el código emite la sesión, marcada con `mfa: true`; el
 * guard no acepta una sesión sin esa marca.
 */
export const PLATFORM_COOKIE = "platform_token";
export const PLATFORM_MFA_COOKIE = "platform_mfa";
const AUDIENCE = "nutreitor-platform";
const MFA_AUDIENCE = "nutreitor-platform-mfa";
const MFA_TTL_S = 300;
/** Códigos fallidos seguidos antes del bloqueo, y cuánto dura (en la base, no en Redis). */
const MFA_MAX_FAILURES = 5;
const MFA_LOCK_MIN = 5;

interface PlatformPayload {
  sub: string;
  aud: string;
  /** Emitido (segundos epoch): una sesión anterior al cambio de contraseña no vale. */
  iat: number;
  /** Pasó por el segundo factor. Sin esto, no es una sesión de consola. */
  mfa?: boolean;
}

/** Usuario de plataforma autenticado, que el guard deja en el request. */
export type PlatformRequest = Request & { platformUser?: PlatformMe };

const BAD_CODE = "Código incorrecto o vencido.";
const BAD_PASS = "Sesión de ingreso vencida. Volvé a poner tu contraseña.";

@Injectable()
export class PlatformAuthService {
  constructor(
    private readonly admin: AdminDbService,
    private readonly jwt: JwtService,
    @Inject(APP_ENV) private readonly env: ApiEnv,
    private readonly rateLimit: RateLimitService,
  ) {}

  /**
   * Paso 1: contraseña. Mismo 401 genérico y mismo costo de verificación en todos los
   * caminos de fallo. No emite sesión: devuelve el pase y si toca alta o código.
   */
  async login(email: string, password: string): Promise<{ pendingToken: string } & PlatformLoginResult> {
    const [u] = await this.admin.db
      .select()
      .from(users)
      .where(eq(users.email, email.toLowerCase()))
      .limit(1);
    const ok = await verifyPassword(u?.hashedPassword ?? (await timingEqualizerHash), password);
    if (!u || !ok || !u.isPlatformAdmin) throw new UnauthorizedException("Credenciales inválidas.");
    await upgradePasswordHash(this.admin.db, u.id, u.hashedPassword, password);
    const pendingToken = await this.jwt.signAsync(
      { sub: u.id },
      { secret: this.env.JWT_ACCESS_SECRET, audience: MFA_AUDIENCE, expiresIn: MFA_TTL_S },
    );
    return { pendingToken, next: u.totpEnabledAt ? "verify" : "enroll" };
  }

  /**
   * Alta del segundo factor: clave nueva, guardada cifrada y sin confirmar. Pedirla de
   * nuevo la reemplaza mientras no se confirme; confirmada, sólo se resetea por CLI.
   */
  async enroll(pendingToken: string): Promise<PlatformMfaEnrollment> {
    const u = await this.pendingUser(pendingToken);
    if (u.totpEnabledAt) throw new ConflictException("Esta cuenta ya tiene el segundo factor configurado.");
    const secret = generateSecret();
    const [updated] = await this.admin.db
      .update(users)
      .set({ totpSecretEnc: sealSecret(this.env.MFA_ENCRYPTION_KEY, u.id, secret), totpLastStep: null })
      .where(and(eq(users.id, u.id), isNull(users.totpEnabledAt)))
      .returning({ id: users.id });
    if (!updated) throw new ConflictException("Esta cuenta ya tiene el segundo factor configurado.");
    const uri = otpauthUri(secret, u.email);
    const qrSvg = await QRCode.toString(uri, { type: "svg", errorCorrectionLevel: "M", margin: 2 });
    return { secret, otpauthUri: uri, qrSvg };
  }

  /**
   * Paso 2: el código. Confirma el alta si estaba pendiente y emite la sesión. Cada paso
   * de 30 s se acepta una sola vez: el UPDATE condicional gana una sola vez aunque
   * lleguen dos pedidos juntos.
   */
  async verifyCode(pendingToken: string, code: string, nowMs = Date.now()): Promise<{ token: string; me: PlatformMe }> {
    const u = await this.pendingUser(pendingToken);
    const verdict = await this.rateLimit.check(PLATFORM_MFA_BY_USER, u.id);
    if (!verdict.ok || (u.totpLockedUntil && u.totpLockedUntil.getTime() > Date.now())) {
      throw new HttpException("Demasiados intentos. Esperá unos minutos.", HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!u.totpSecretEnc) throw new UnauthorizedException(BAD_CODE);
    let secret: string;
    try {
      secret = openSecret(this.env.MFA_ENCRYPTION_KEY, u.id, u.totpSecretEnc);
    } catch {
      // La llave rotó o la fila se tocó a mano: hay que resetear por CLI.
      throw new UnauthorizedException(BAD_CODE);
    }
    const step = matchStep(secret, code, nowMs);
    if (step === null) return this.failCode(u.id);
    const [won] = await this.admin.db
      .update(users)
      .set({
        totpLastStep: step,
        totpEnabledAt: sql`coalesce(${users.totpEnabledAt}, now())`,
        totpFailedCount: 0,
        totpLockedUntil: null,
      })
      .where(
        and(
          eq(users.id, u.id),
          eq(users.totpSecretEnc, u.totpSecretEnc),
          or(isNull(users.totpLastStep), lt(users.totpLastStep, step)),
        ),
      )
      .returning({ id: users.id });
    if (!won) return this.failCode(u.id);
    const token = await this.jwt.signAsync(
      { sub: u.id, mfa: true },
      {
        secret: this.env.JWT_ACCESS_SECRET,
        audience: AUDIENCE,
        expiresIn: this.env.PLATFORM_SESSION_TTL as JwtSignOptions["expiresIn"],
      },
    );
    return { token, me: { id: u.id, email: u.email, fullName: u.fullName } };
  }

  /**
   * Suma un fallido de forma atómica; al quinto bloquea y reinicia la cuenta. Vive en
   * la base para que un Redis caído (límite fail-open) no deje probar sin tope.
   */
  private async failCode(userId: string): Promise<never> {
    await this.admin.db
      .update(users)
      .set({
        totpFailedCount: sql`case when ${users.totpFailedCount} + 1 >= ${MFA_MAX_FAILURES} then 0 else ${users.totpFailedCount} + 1 end`,
        totpLockedUntil: sql`case when ${users.totpFailedCount} + 1 >= ${MFA_MAX_FAILURES} then now() + make_interval(mins => ${MFA_LOCK_MIN}) else ${users.totpLockedUntil} end`,
      })
      .where(eq(users.id, userId));
    throw new UnauthorizedException(BAD_CODE);
  }

  /** Verifica la sesión: firma, segundo factor y que el usuario siga siendo operador. */
  async verify(token: string): Promise<PlatformMe | null> {
    const payload = await this.decode(token, AUDIENCE);
    if (!payload?.mfa) return null;
    const u = await this.operator(payload);
    return u ? { id: u.id, email: u.email, fullName: u.fullName } : null;
  }

  setCookie(res: Response, token: string): void {
    res.cookie(PLATFORM_COOKIE, token, { ...this.cookieBase(), maxAge: ttlMs(this.env) });
  }

  clearCookie(res: Response): void {
    res.clearCookie(PLATFORM_COOKIE, this.cookieBase());
  }

  setPendingCookie(res: Response, token: string): void {
    res.cookie(PLATFORM_MFA_COOKIE, token, { ...this.cookieBase(), maxAge: MFA_TTL_S * 1000 });
  }

  clearPendingCookie(res: Response): void {
    res.clearCookie(PLATFORM_MFA_COOKIE, this.cookieBase());
  }

  private async pendingUser(token: string) {
    const payload = await this.decode(token, MFA_AUDIENCE);
    const u = payload ? await this.operator(payload) : null;
    if (!u) throw new UnauthorizedException(BAD_PASS);
    return u;
  }

  private async decode(token: string, audience: string): Promise<PlatformPayload | null> {
    try {
      return await this.jwt.verifyAsync<PlatformPayload>(token, { secret: this.env.JWT_ACCESS_SECRET, audience });
    } catch {
      return null;
    }
  }

  /** El operador del token, si sigue siéndolo y no cambió la contraseña después. */
  private async operator(payload: PlatformPayload) {
    const [u] = await this.admin.db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        passwordChangedAt: users.passwordChangedAt,
        totpSecretEnc: users.totpSecretEnc,
        totpEnabledAt: users.totpEnabledAt,
        totpLockedUntil: users.totpLockedUntil,
      })
      .from(users)
      .where(and(eq(users.id, payload.sub), eq(users.isPlatformAdmin, true)))
      .limit(1);
    if (!u) return null;
    // Cambió la contraseña después de emitirse el token (ADR 0029): afuera. El iat
    // tiene resolución de segundos, así que se compara contra el segundo del cambio.
    if (u.passwordChangedAt && payload.iat < Math.floor(u.passwordChangedAt.getTime() / 1000)) {
      return null;
    }
    return u;
  }

  private cookieBase(): CookieOptions {
    // `strict`: la consola no se abre desde links de otros sitios con la sesión puesta.
    return { httpOnly: true, sameSite: "strict", secure: this.env.COOKIE_SECURE, path: "/" };
  }
}

function ttlMs(env: ApiEnv): number {
  const m = /^(\d+)\s*s?$/.exec(env.PLATFORM_SESSION_TTL);
  return (m ? Number(m[1]) : 7200) * 1000;
}

@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(private readonly auth: PlatformAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PlatformRequest>();
    if (req.headers["x-tenant-slug"]) {
      throw new ForbiddenException("La consola de plataforma no se usa desde un subdominio.");
    }
    const token = (req as Request & { cookies?: Record<string, string> }).cookies?.[PLATFORM_COOKIE];
    const me = token ? await this.auth.verify(token) : null;
    if (!me) throw new UnauthorizedException("Sesión de plataforma inválida.");
    req.platformUser = me;
    return true;
  }
}
