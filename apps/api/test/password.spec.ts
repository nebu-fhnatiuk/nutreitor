import { hashPassword, needsRehash, verifyPassword } from "@nutreitor/db/password";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

/** Hash de contraseñas (KAN-15): argon2id, y bcrypt sólo para leer cuentas viejas. */
describe("password", () => {
  it("hashea con argon2id y los parámetros de OWASP (m=19 MiB, t=2, p=1)", async () => {
    const h = await hashPassword("una-clave-larga");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(h, "una-clave-larga")).toBe(true);
    expect(await verifyPassword(h, "otra-clave")).toBe(false);
  });

  it("sigue verificando un hash bcrypt de una cuenta vieja", async () => {
    const legacy = bcrypt.hashSync("clave-vieja", 4);
    expect(await verifyPassword(legacy, "clave-vieja")).toBe(true);
    expect(await verifyPassword(legacy, "otra")).toBe(false);
  });

  it("pide rehash para bcrypt y para argon2 con otros parámetros, no para el actual", async () => {
    expect(needsRehash(bcrypt.hashSync("x", 4))).toBe(true);
    expect(needsRehash(await hashPassword("x"))).toBe(false);
    expect(needsRehash("$argon2id$v=19$m=4096,t=3,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g")).toBe(true);
  });

  it("un hash roto no tira: devuelve false", async () => {
    expect(await verifyPassword("no-es-un-hash", "x")).toBe(false);
  });
});
