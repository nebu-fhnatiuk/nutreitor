import { UnauthorizedException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Módulo de contraseñas mockeado: capturamos el spy de verifyPassword vía vi.hoisted
// (la factory de vi.mock se hoistea por encima de los imports).
const { compareMock } = vi.hoisted(() => ({ compareMock: vi.fn() }));
vi.mock("@nutreitor/db/password", () => ({
  verifyPassword: compareMock,
  timingEqualizerHash: Promise.resolve("$argon2id$v=19$m=19456,t=2,p=1$dummy$dummy"),
  hashPassword: vi.fn(),
  needsRehash: () => false,
}));

import { AuthService } from "../src/core/auth/auth.service.js";

/**
 * Verifica la mitigación del timing oracle del login: en los tres caminos de
 * fallo (user inexistente / membership inexistente / password incorrecta) se
 * ejecuta SIEMPRE la verificación de la contraseña y se lanza el MISMO error genérico. Probar el
 * invariante "siempre compara" es determinista; medir milisegundos sería flaky.
 */
describe("AuthService.login — anti-timing / anti-enumeración", () => {
  const org = {
    id: "11111111-1111-1111-1111-111111111111",
    name: "Demo",
    slug: "demo",
    region: "us-east-1",
  };
  const user = {
    id: "22222222-2222-2222-2222-222222222222",
    email: "pro@demo.test",
    fullName: "Pro Demo",
    hashedPassword: "$2a$10$realhashrealhashrealhash",
  };

  let service: AuthService;
  let resolver: { bySlug: ReturnType<typeof vi.fn>; byId: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    compareMock.mockReset();
    compareMock.mockResolvedValue(false); // password siempre "no coincide" → todos fallan
    resolver = { bySlug: vi.fn().mockResolvedValue(org), byId: vi.fn() };

    service = new AuthService(
      {} as never, // AdminDbService: las lecturas se stubbean abajo
      resolver as never,
      {} as never, // JwtService: no se alcanza (todos los caminos tiran antes de emitir)
      {} as never, // TenantDbService: tampoco se alcanza
      { JWT_ACCESS_SECRET: "x", ACCESS_TTL: "900s", REFRESH_TTL_DAYS: 30 } as never,
    );
  });

  async function expectGenericFailure(): Promise<string> {
    try {
      await service.login("demo", "pro@demo.test", "wrong-password");
      throw new Error("login no lanzó");
    } catch (e) {
      expect(e).toBeInstanceOf(UnauthorizedException);
      return (e as UnauthorizedException).message;
    }
  }

  it("user inexistente: verifica la contraseña (contra el hash dummy) y falla genérico", async () => {
    vi.spyOn(service as never as { findUserByEmail: () => unknown }, "findUserByEmail").mockResolvedValue(null);
    // findMembershipRole ahora corre SIEMPRE (con ids nulos) para igualar timing.
    vi.spyOn(service, "findMembershipRole").mockResolvedValue(null);

    const msg = await expectGenericFailure();

    expect(compareMock).toHaveBeenCalledTimes(1);
    // Camino sin user → verifica contra el hash fijo precomputado.
    expect(compareMock.mock.calls[0]?.[0]).toMatch(/^\$argon2id\$/);
    expect(msg).toBe("Credenciales inválidas.");
  });

  it("membership inexistente: verifica la contraseña (contra el hash real) y falla genérico", async () => {
    vi.spyOn(service as never as { findUserByEmail: () => unknown }, "findUserByEmail").mockResolvedValue(user);
    vi.spyOn(service, "findMembershipRole").mockResolvedValue(null);

    const msg = await expectGenericFailure();

    expect(compareMock).toHaveBeenCalledTimes(1);
    expect(compareMock.mock.calls[0]?.[0]).toBe(user.hashedPassword);
    expect(msg).toBe("Credenciales inválidas.");
  });

  it("password incorrecta: verifica la contraseña y falla genérico", async () => {
    vi.spyOn(service as never as { findUserByEmail: () => unknown }, "findUserByEmail").mockResolvedValue(user);
    vi.spyOn(service, "findMembershipRole").mockResolvedValue("professional");

    const msg = await expectGenericFailure();

    expect(compareMock).toHaveBeenCalledTimes(1);
    expect(msg).toBe("Credenciales inválidas.");
  });

  it("los tres caminos son indistinguibles: mismo error y siempre comparan", async () => {
    const messages = new Set<string>();

    vi.spyOn(service as never as { findUserByEmail: () => unknown }, "findUserByEmail").mockResolvedValue(null);
    vi.spyOn(service, "findMembershipRole").mockResolvedValue(null);
    messages.add(await expectGenericFailure());

    vi.restoreAllMocks();
    resolver.bySlug.mockResolvedValue(org);
    vi.spyOn(service as never as { findUserByEmail: () => unknown }, "findUserByEmail").mockResolvedValue(user);
    vi.spyOn(service, "findMembershipRole").mockResolvedValue(null);
    messages.add(await expectGenericFailure());

    vi.restoreAllMocks();
    resolver.bySlug.mockResolvedValue(org);
    vi.spyOn(service as never as { findUserByEmail: () => unknown }, "findUserByEmail").mockResolvedValue(user);
    vi.spyOn(service, "findMembershipRole").mockResolvedValue("professional");
    messages.add(await expectGenericFailure());

    // Un único mensaje para los tres caminos → indistinguibles para el cliente.
    expect(messages.size).toBe(1);
  });
});
